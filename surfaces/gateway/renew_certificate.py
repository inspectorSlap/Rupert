#!/usr/bin/env python3
"""Issue/renew a gateway leaf under a stable local CA; run from a root timer.
The gateway receives only leaf-key access. CA rollover remains an explicit operation.
"""
import argparse
import fcntl
import grp
import os
from pathlib import Path
import re
import secrets
import shutil
import ssl
import subprocess
import tempfile


def openssl(*args, check=True):
    return subprocess.run(['openssl', *map(str, args)], check=check,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def renew(base, name, group, initialize=False, force=False):
    if not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?', name):
        raise ValueError('invalid certificate DNS name')
    gid = grp.getgrnam(group).gr_gid
    base = Path(base).absolute()
    if base.is_symlink():
        raise ValueError('PKI root must not be a symlink')
    base.mkdir(mode=0o755, parents=True, exist_ok=True)
    st = base.stat()
    if st.st_uid != os.geteuid() or st.st_mode & 0o022:
        raise ValueError('PKI root must be owned by issuer and not group/world writable')
    with (base/'renew.lock').open('a') as lock:
        os.chmod(base/'renew.lock', 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        signer = base/'signer'
        signer.mkdir(mode=0o700, exist_ok=True)
        if signer.is_symlink(): raise ValueError('invalid signer directory')
        os.chmod(signer, 0o700)
        ca_key, ca_cert = signer/'ca.key', base/'ca.pem'
        if not ca_key.exists() or not ca_cert.exists():
            if not initialize or ca_key.exists() or ca_cert.exists():
                raise ValueError('CA absent or incomplete; explicit initialization required')
            openssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
                    '-nodes','-keyout',ca_key,'-out',ca_cert,'-days','1825',
                    '-subj','/CN=Rupert Home Gateway CA',
                    '-addext','basicConstraints=critical,CA:TRUE,pathlen:0',
                    '-addext','keyUsage=critical,keyCertSign,cRLSign')
            ca_key.chmod(0o600); ca_cert.chmod(0o644)
        if openssl('x509','-in',ca_cert,'-checkend',str(91*86400),'-noout',check=False).returncode:
            raise ValueError('CA nearing expiry; provision a new trust anchor before renewing')
        current = base/'current'
        if current.exists() and not force:
            leaf = current/'server.pem'
            valid = openssl('verify','-CAfile',ca_cert,'-verify_hostname',name,leaf,check=False).returncode == 0
            if valid and openssl('x509','-in',leaf,'-checkend',str(30*86400),'-noout',check=False).returncode == 0:
                context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                context.load_cert_chain(leaf,current/'server.key')
                return False
        generation=Path(tempfile.mkdtemp(prefix='leaf-',dir=base))
        try:
            os.chown(generation,-1,gid); generation.chmod(0o750)
            key, csr, cert = generation/'server.key',generation/'request.csr',generation/'server.pem'
            openssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
                    '-nodes','-keyout',key,'-out',csr,'-subj','/CN='+name)
            key.chmod(0o600)
            ext=generation/'extensions.cnf'
            ext.write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:'+name+'\n')
            openssl('x509','-req','-in',csr,'-CA',ca_cert,'-CAkey',ca_key,
                    '-set_serial','0x'+secrets.token_hex(16),'-out',cert,'-days','90','-sha256','-extfile',ext)
            openssl('verify','-CAfile',ca_cert,'-verify_hostname',name,cert)
            context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key)
            for path in (key,cert): os.chown(path,-1,gid);path.chmod(0o640)
            csr.unlink();ext.unlink()
            pending=base/'current.next'
            if pending.is_symlink(): pending.unlink()
            pending.symlink_to(generation.name)
            pending.replace(current)
        except BaseException:
            shutil.rmtree(generation)
            raise
        # Keep current and one previous generation for rollback, bounded storage.
        old=sorted((p for p in base.glob('leaf-*') if p.is_dir() and not p.is_symlink()),key=lambda p:p.stat().st_mtime,reverse=True)
        for path in old[2:]: shutil.rmtree(path)
        return True


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--base',required=True);parser.add_argument('--name',required=True)
    parser.add_argument('--group',required=True);parser.add_argument('--initialize',action='store_true')
    parser.add_argument('--force',action='store_true')
    parser.add_argument('--restart-service')
    args=parser.parse_args()
    os.umask(0o077)
    changed=renew(args.base,args.name,args.group,args.initialize,args.force)
    marker=Path(args.base)/'service-generation'
    generation=os.readlink(Path(args.base)/'current')
    applied=marker.read_text().strip() if marker.exists() else ''
    if args.restart_service and (changed or applied != generation):
        if not re.fullmatch(r'[a-zA-Z0-9_-]+\.service',args.restart_service): raise ValueError('invalid service name')
        subprocess.run(['systemctl','try-restart',args.restart_service],check=True)
        marker.write_text(generation+'\n');marker.chmod(0o600)
    print('Certificate renewed' if changed else 'Certificate still valid; no change')
