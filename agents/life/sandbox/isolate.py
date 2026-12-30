"""Install kernel restrictions before reading the job. Failure aborts execution."""
import ctypes as c
import errno
import os
import resource
import sys

MASKED_EQ = 7  # SCMP_CMP_MASKED_EQ: (argument & a) == b
CLONE_THREAD = 0x00010000
# time, mount, cgroup, uts, ipc, user, pid and net
NAMESPACES = (0x80, 0x00020000, 0x02000000, 0x04000000, 0x08000000, 0x10000000, 0x20000000, 0x40000000)


class Compare(c.Structure):
    _fields_ = [('arg', c.c_uint), ('op', c.c_int), ('a', c.c_uint64), ('b', c.c_uint64)]


def restrict():
    if os.getuid() == 0 or sys.platform != 'linux':
        raise RuntimeError('Unprivileged Linux worker required')
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (32 << 20, 32 << 20))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    lib = c.CDLL('libseccomp.so.2')
    lib.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError('seccomp initialization failed')
    # No sockets (including metadata), additional processes, namespace changes or parent inspection.
    denied = b'socket socketpair connect bind listen accept accept4 sendto sendmsg sendmmsg io_uring_setup io_uring_enter io_uring_register ptrace process_vm_readv process_vm_writev pidfd_getfd fork vfork execve execveat setsid setpgid unshare setns mount kill tkill tgkill'
    lib.seccomp_rule_add_array.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint, c.POINTER(Compare)]

    def deny(name, error=errno.EPERM, *when):
        number = lib.seccomp_syscall_resolve_name(name)
        if number == -1 or lib.seccomp_rule_add_array(ctx, 0x50000 | error, number, len(when), (Compare * len(when))(*when)):
            raise RuntimeError('Cannot restrict syscall')

    for name in denied.split():
        deny(name)
    # Data libraries need threads. A clone may only add one to this process, never a process or a namespace.
    deny(b'clone', errno.EPERM, Compare(0, MASKED_EQ, CLONE_THREAD, 0))
    for namespace in NAMESPACES:
        deny(b'clone', errno.EPERM, Compare(0, MASKED_EQ, namespace, namespace))
    # clone3 hides its flags behind a pointer. "Not available" makes the C library use clone.
    deny(b'clone3', errno.ENOSYS)
    if lib.seccomp_load(ctx):
        raise RuntimeError('Cannot install worker policy')
    lib.seccomp_release(ctx)


restrict()
# A number prints as 0.5. NumPy 2 would print np.float64(0.5) in what Rupert reads and passes on.
import numpy
numpy.set_printoptions(legacy='1.25')
exec(compile(sys.stdin.read(), '<job>', 'exec'), {'__name__': '__main__'})
