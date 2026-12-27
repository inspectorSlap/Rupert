from pathlib import Path
import subprocess, os, stat, json, hashlib, sys
image=Path(sys.argv[1]) if len(sys.argv) > 1 else Path('/build/pmbootstrap/chroot_native/home/pmos/rootfs/samsung-gta2slte.img')
expected=json.loads(Path('/build/rootfs-validation.json').read_text())
def run(args): return subprocess.check_output(args,text=True,stderr=subprocess.STDOUT)
def digest(path):
 h=hashlib.sha256()
 with path.open('rb') as f:
  for chunk in iter(lambda:f.read(8*1024*1024),b''): h.update(chunk)
 return h.hexdigest()
loop=run(['losetup','--find','--show','--read-only','--partscan',str(image)]).strip()
checks={}; mounted=[]
try:
 for i in (1,2):
  sys=Path('/sys/class/block')/(Path(loop).name+'p'+str(i))
  major,minor=map(int,(sys/'dev').read_text().strip().split(':'))
  node=Path(loop+'p'+str(i)); num=os.makedev(major,minor)
  if node.exists() and node.stat().st_rdev!=num:
   assert stat.S_ISBLK(node.stat().st_mode);node.unlink()
  if not node.exists():os.mknod(node,stat.S_IFBLK|0o600,num)
  checks['partition_'+str(i)]={'fsck':run(['e2fsck','-f','-n',str(node)]),'blkid':run(['blkid','-p',str(node)])}
  target=Path('/build/verify')/('boot' if i==1 else 'root');target.mkdir(parents=True,exist_ok=True)
  run(['mount','-o','ro' if i==1 else 'ro,noload',str(node),str(target)]);mounted.append(target)
 boot=Path('/build/verify/boot'); root=Path('/build/verify/root')
 for name,key in [('vmlinuz','kernel_sha256'),('msm8917-samsung-gta2slte.dtb','dtb_sha256'),('initramfs','initramfs_sha256')]:assert digest(boot/name)==expected[key],name
 assert (boot/'extlinux/extlinux.conf').read_text()==expected['extlinux']
 assert not (boot/'lk2nd.img').exists()
 assert 'user:x:10000:10000:' in (root/'etc/passwd').read_text()
 for part in checks.values():
  uuid=part['blkid'].split('UUID="',1)[1].split('"',1)[0];assert uuid in expected['extlinux']
 checks['image_boot_files_match']=True
 checks['image_bytes']=image.stat().st_size
 checks['image_sha256']=digest(image)
 checks['partitions']=json.loads(run(['sfdisk','--json',str(image)]))
 Path('/build/image-validation.json').write_text(json.dumps(checks,indent=2)+'\n')
 print(json.dumps(checks,indent=2))
finally:
 for target in reversed(mounted):subprocess.run(['umount',str(target)],check=True)
 subprocess.run(['losetup','--detach',loop],check=True)
