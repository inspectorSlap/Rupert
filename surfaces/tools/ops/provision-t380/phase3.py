"""Phase 3: the USERDATA write with fastboot, then the first restart. About 4 minutes; the person's
hands: none.

`fastboot -s <unit> -S 256M flash userdata <image>`, one attempt; then `fastboot reboot`.
Needs --approve-write userdata and --image-sha256 equal to the image and its manifest.
Erases Android's data on this unit (nothing on it can be had back)."""
import t380lib as L
import phase0
import phase2


def run(ctx):
    if 'userdata' not in ctx.args.approve_write:
        raise L.NeedsApproval('the USERDATA write needs your approval; run with '
                              '--approve-write userdata --image-sha256 <hash in the proposal>')
    if not ctx.args.image_sha256:
        raise L.Stop('--image-sha256 is required for the USERDATA write')
    if ctx.status(3) in ('attempted', 'failed', 'done'):
        raise L.Stop('the USERDATA write was already attempted on this unit; it runs once. See '
                     'step 13 of docs/build/3-tablet.md')
    if ctx.status(2) != 'done':
        raise L.Stop('phase 2 (lk2nd) has not passed for this unit')
    ctx.say('checking the image again, the charging guard in it included (about 15 s)')
    # All of phase 0's checks of the files: the image may have been made again since. Its hash, the
    # manifest's and --image-sha256 must agree, or this stops.
    image = phase0.check_images(ctx)['image_sha256']
    serial = phase2.one_lk2nd(ctx)
    ctx.mark(3, 'attempted')
    ctx.store.write('userdata-write.log', f'image {ctx.userdata_image.name} sha256 {image}\n'
                    'command: fastboot -s <unit> -S 256M flash userdata <image>\n')
    ctx.say('writing USERDATA (one attempt, about 200 s)')
    start = ctx.runner.now()
    pieces = [0]

    def on_line(line):
        if line.lstrip().startswith('Writing'):
            pieces[0] += 1
            ctx.say(f'  piece {pieces[0]} written')
    ctx.say('  the screen may show coloured lines meanwhile; leave the cable and the keys alone')
    r = ctx.runner.stream(['fastboot', '-s', serial, '-S', '256M', 'flash', 'userdata', str(ctx.userdata_image)],
                          on_line, timeout=1200)
    ctx.store.write('userdata-write.log', r.out + f'\nexit {r.rc} seconds {round(ctx.runner.now() - start)}\n',
                    append=True)
    if not r.ok or 'FAILED' in r.out:
        ctx.mark(3, 'failed', exit=r.rc)
        raise L.Stop(f'fastboot exited {r.rc}; no retry. The bootloader is unchanged and still starts: '
                     'see step 13 of docs/build/3-tablet.md')
    chunks = r.out.count('Writing')
    ctx.say(f'USERDATA written: exit 0 in {round(ctx.runner.now() - start)} s, {chunks} chunk(s)')
    ctx.runner.run(['fastboot', '-s', serial, 'reboot'], timeout=30)
    ctx.say('restarting into Linux')
