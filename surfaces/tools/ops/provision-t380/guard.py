"""--guard: is the charging guard doing its work? One reading over Wi-Fi, with the tablet on its wall charger, in
words. Needs phase 5 and nothing of a Pi. Exit status 0 only when the guard is there and charging is right."""
import t380lib as L

NOT_CHARGING = {
    'source': 'it sees no wall charger. On a computer that is right; on a wall charger, try the original one and its cable',
    'sensor': 'a temperature sensor cannot be read. Unplug the tablet and do not use it as a panel',
    'hot': 'the battery is or was too hot. It charges again below 35 C. Unplug it if the room is not hot, and find out why',
    'cold': 'the battery is too cold. It charges again above 10 C',
    'stabilizing': 'it has just seen the charger and is waiting. Ask again in half a minute',
}


def verdict(line):
    """(good, words) for the guard's own line."""
    f = dict(p.split('=', 1) for p in line.split() if '=' in p)
    if f.get('profile') != L.GUARD_PROFILE:
        return False, 'NO GUARD. Take the tablet off the charger now, and do not put it back'
    number = f.get('reason', '')
    reason = L.GUARD_REASONS[int(number)] if number.isdigit() and int(number) < len(L.GUARD_REASONS) else number or '?'
    warmest = max((int(f[k]) for k in ('pack_candidate_decic', 'gauge_decic') if f.get(k, '').lstrip('-').isdigit()), default=None)
    heat = f'{warmest / 10:.1f} C at most' if warmest is not None else 'temperature unread'
    if f.get('enabled') == '1':
        if warmest is None or warmest > 400:
            return False, f'the guard is there but {heat}: unplug the tablet and find out why'
        if warmest > 350:
            return True, f'the guard is there and lets it charge; {heat}. Usual while it is busy or just was; for a panel at rest in a ' \
                         'normal room it is too warm, so look again in ten minutes'
        return True, f'the guard is there and lets it charge; {heat}'
    return False, f'the guard is there and holds charging back: {NOT_CHARGING.get(reason, reason)}; {heat}'


def read(ctx):
    if ctx.status(5) != 'done':
        raise L.Stop('phase 5 (Wi-Fi) has not passed for this unit: the guard is read over Wi-Fi')
    r = ctx.tablet('guard.sh', via='wifi', timeout=30)
    f = L.parse_kv(r.out)
    if 'guard_line' not in f:
        raise L.Stop('the tablet does not answer over Wi-Fi. Touch its screen and try again; until it does, treat it as unguarded')
    good, words = verdict(f['guard_line'])
    ctx.say(f['guard_line'].strip() or '(no line)')
    ctx.say(f'battery {f.get("battery_capacity")} %, {f.get("battery_ma")} mA')
    ctx.say(words)
    return L.DONE if good else L.STOPPED
