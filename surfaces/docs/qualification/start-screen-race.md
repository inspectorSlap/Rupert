# A blank screen at a tablet's first start

26 December 2026, on a new SM-T380 with the image of `hardware/own-build` (Nura v26.12). Read over the cable.

- The start animation, `plymouthd`, ended with a segmentation fault at **every** start looked at, when it was told to quit. The project's running tablets show the same in their own records, and had a login session at each of those starts.
- At the slow first start `greetd` was started less than 0.1 s after that crash. Its worker then stayed in the kernel's
  `vt_waitactive`: it had asked for console 7, and console 1, which the crashed program had held, was still in graphics mode with
  process-controlled switching. No login session was ever made, so the screen stayed blank, and the speaker's start level failed
  too, because it needs that session's sound service.
- Console 1 set to text mode, and console 7 asked for again, by hand: the login screen came at once.
- After a restart the crash was there again and the login screen came by itself. So it's a race, and a slow start loses it.

**Likely mechanism, from the kernel's code, not observed:** with process-controlled switching the kernel signals the program that holds
the console and waits for its answer. A program that has crashed and isn't cleared away yet still takes the signal and never answers.

**The fix:** `hardware/sm-t380/fixes/10-rupert-release-screen.conf`. Before greetd starts, the console in use goes back to text mode and
automatic switching. Nobody owns it at that moment. If the line fails, greetd starts as before.

**Not tried on a tablet yet.** The crash itself is in plymouth and is left as it is.

## Trying it on a tablet

`sp` stands for the ssh command to that tablet. Run it from this repository's folder.

```sh
computer$ sp 'sudo -n sh -c "mkdir -p /etc/systemd/system/greetd.service.d && cat > /etc/systemd/system/greetd.service.d/10-rupert-release-screen.conf && systemctl daemon-reload"' < hardware/sm-t380/fixes/10-rupert-release-screen.conf
computer$ sp 'systemctl show greetd -p DropInPaths'        # names the new file
computer$ sp 'sudo -n systemctl reboot'
computer$ sp 'systemctl show greetd -p ExecStartPre -p ActiveState; loginctl list-sessions --no-legend'
```

Good: the screen comes up by itself, `status=0` in the `ExecStartPre` line, `ActiveState=active`, and a session. Restart it ten times. That shows
that the fix does no harm. It doesn't show that it cures the race, because an ordinary restart came up without it too. Only the
slow first start of a new image shows that: write an image that has the fix, and see that the login screen comes without a restart.

To take it off: `sp 'sudo -n sh -c "rm /etc/systemd/system/greetd.service.d/10-rupert-release-screen.conf && systemctl daemon-reload"'`.
