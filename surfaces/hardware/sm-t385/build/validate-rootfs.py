from pathlib import Path
import hashlib, json, subprocess, sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import image_checks
# --development-login: the first tablet's image, which keeps a usable password on purpose.
development_login = '--development-login' in sys.argv[1:]
# --own-build MODEL: an image someone built from hardware/own-build. Its kernel and tree are theirs, so
# they are not compared with this project's; the charging guard must be in them instead.
own=sys.argv[sys.argv.index('--own-build')+1] if '--own-build' in sys.argv[1:] else None
assert own in (None,'sm-t380','sm-t385')
r=Path('/build/pmbootstrap/chroot_rootfs_samsung-gta2slte')
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
packages=subprocess.check_output(['chroot',str(r),'apk','list','--installed'],text=True)
required=['device-samsung-gta2slte-0.1-r35' if own else 'device-samsung-gta2slte-0.1-r34','linux-postmarketos-qcom-msm89x7-7.1.3-r82','libcamera-99990.7.2-r8','libcamera-tools-99990.7.2-r8']
for pkg in required: assert any(line.startswith(pkg+' ') for line in packages.splitlines()),pkg
assert not (r/'boot/lk2nd.img').exists()
assert not any(line.startswith('lk2nd-') for line in packages.splitlines())
assert 'user:x:10000:10000:' in (r/'etc/passwd').read_text()
assert (r/'etc/systemd/system/multi-user.target.wants/sshd.service').is_symlink()
if own: guarded=image_checks.guard_in_rootfs(r,own,packages)
else:
 assert sha(r/'boot/vmlinuz')=='1af5f578e541750a774e76c57230dae66c848e89326fb1931ab682e95434be2f'
 assert sha(r/'boot/msm8917-samsung-gta2slte.dtb')=='0ca53d106f4fd54468fa6ce0e8fa448852b51dc771537624a008db932d7f95ba'
firmware=[str(p.relative_to(r)) for p in (r/'usr/lib/firmware').rglob('WCNSS*')]
assert not any('/wlan/prima/' in n for n in firmware)
config=(r/'boot/config').read_text(); assert 'CONFIG_NF_TABLES=m' in config or 'CONFIG_NF_TABLES=y' in config
boot=(r/'boot/extlinux/extlinux.conf').read_text()
for name in ['/vmlinuz','/msm8917-samsung-gta2slte.dtb','/initramfs']: assert name in boot
# A fleet image is no unit's: no SSH host key, machine id, access key or usable password.
identity=image_checks.identity_problems(r, allow_login=development_login)
assert not identity, identity
result={'required_packages':required,'kernel_sha256':sha(r/'boot/vmlinuz'),'dtb_sha256':sha(r/'boot/msm8917-samsung-gta2slte.dtb'),'initramfs_sha256':sha(r/'boot/initramfs'),'extlinux':boot,'generic_lk2nd_present':False,'upstream_donor_calibration_installed':False,'other_firmware_WCNSS_paths':firmware,'user_uid':10000,'ssh_enabled':True,'nftables_configured':True,'unit_identity_in_rootfs':identity,'usable_password_allowed':development_login,'physical_boot_tested':False}
if own: result['own_build']=guarded
Path('/build/rootfs-validation.json').write_text(json.dumps(result,indent=2)+'\n')
Path('/build/rootfs-packages.txt').write_text(packages)
print(json.dumps(result,indent=2))
