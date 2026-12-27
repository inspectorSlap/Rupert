#!/bin/sh
# Render every state of one room from the simulator, off-screen, at 400 x 640.
# Usage: render.sh ROOM <path to surface-simulator> <output directory> [scale]
#   ROOM: bedroom, familyroom, kitchen, household, doorbell (the kitchen pack's doorbell states), or twolamps,
#   seasonal or manylights (a general layout, in a room of the invented house of gateway/examples), or a pack that
#   brings its own states in runtime/surfaces/ROOM/render.sh
# Pass scale 2 for 800 x 1280, the panel's pixel size. One script for every room; render-ROOM.sh remain as wrappers of this.
# These are simulator images, drawn by Qt's software renderer. They are not evidence of how
# the tablet renders, responds, wakes, chimes or draws power.
ROOM=${1:-}; SIM=${2:-}; OUT=${3:-}
OWN=
case "$ROOM" in bedroom|familyroom|kitchen|household|doorbell|twolamps|seasonal|manylights) ;;
*[!a-z]*|'') ROOM= ;;
*) OWN=$(dirname "$0")/../surfaces/$ROOM/render.sh; [ -f "$OWN" ] || ROOM= ;; esac
[ -n "$ROOM" ] || { echo "usage: render.sh bedroom|familyroom|kitchen|household|doorbell|twolamps|seasonal|manylights SIMULATOR OUTDIR [scale]" >&2; exit 2; }
[ -n "$SIM" ] && [ -n "$OUT" ] || { echo "usage: render.sh ROOM SIMULATOR OUTDIR [scale]" >&2; exit 2; }
export QT_QPA_PLATFORM=offscreen QT_SCALE_FACTOR=${4:-1}
# The simulator needs --surface; the room's data follows it.
g() { name=$1; shift; "$SIM" --surface "$surface" --time "$T" $extra --grab "$OUT/$name.png" "$@" 2>&1 | grep -v 'qt.qpa.fonts' ; }

# The TV keyboard (tv-text-v1) on the TV page: the KEYBOARD key, then the slider in each state.
# Only with --tv-text, so every state above renders exactly as before.
tv_keyboard() {
    k='--caps all --tab tv'
    g kb01-key                $k --tv-text open
    g kb02-open               $k --tv-text open --tv-keyboard open
    g kb03-ready              $k --tv-text ready --tv-keyboard open
    g kb04-typing-live        $k --tv-text ready --tv-keyboard open --tv-type 'lanterns ad' --grab-after-ms 1500
    g kb05-sending            $k --tv-text open --tv-keyboard open --tv-type comet --tv-send --tv-text-outcome none
    g kb06-sent               $k --tv-text ready --tv-keyboard open --tv-type comet --tv-send --grab-after-ms 1500
    g kb07-not-sent           $k --tv-text open --tv-keyboard open --tv-type comet --tv-send --tv-text-outcome not-sent --grab-after-ms 1500
    g kb08-not-confirmed      $k --tv-text open --tv-keyboard open --tv-type comet --tv-send --tv-text-outcome unknown --grab-after-ms 1500
    g kb09-connecting         $k --tv-text connecting --tv-keyboard open
    g kb10-pairing            $k --tv-text pairing --tv-keyboard open
    g kb11-refused            $k --tv-text refused --tv-keyboard open
    g kb12-unavailable        $k --tv-text unavailable --tv-keyboard open
    g kb13-no-text-box-hint   $k --tv-text nobox --tv-keyboard open --tv-type news
    g kb14-hidden-held        $k --tv-text open --tv-keyboard hidden
}

# The TV's titles (tv-titles-v1): the SEARCH page, its title sheet, the recents, and "opened from
# here" on the TV page. Only with --tv-titles, so every state above renders exactly as before.
# The titles are the simulator's invented ones and the pictures drawn stand-ins
# (TitleFixtures.js, generate-title-art.py).
tv_titles() {
    s='--caps all --tv-titles --tab search'; f='--titles-type lantern --titles-find'; late='--grab-after-ms 1600'
    g ts01-search-ready            $s
    g ts02-search-typing           $s --titles-type lantern $late
    g ts03-searching               $s $f --titles-answer never $late
    g ts04-results                 $s $f $late
    g ts05-results-no-pictures     $s $f --titles-art never $late
    g ts06-results-keyboard-raised $s $f --titles-keyboard up $late
    g ts07-none-found              $s --titles-type lanternz --titles-find --titles-answer none $late
    g ts08-cannot-search           $s $f --titles-answer unavailable $late
    g ts09-results-link-down       $s $f --drop-after-ms 1200 --no-wake-cover --grab-after-ms 1900
    g ts10-sheet                   $s $f --titles-sheet 0 $late
    g ts11-sheet-app-only          $s $f --titles-sheet 2 $late
    g ts12-sheet-library-server    $s $f --titles-sheet 3 $late
    g ts13-sheet-tv-off            $s $f --titles-sheet 0 --tv-power off $late
    g ts14-opening                 $s $f --titles-sheet 0 --titles-open 0 --titles-outcome never --grab-after-ms 1900
    g ts15-opened-from-here        $s $f --titles-sheet 0 --titles-open 0 --grab-after-ms 2500
    g ts16-opened-no-picture       $s $f --titles-art never --titles-sheet 0 --titles-open 0 --grab-after-ms 2500
    g ts17-app-opened-not-at-title $s $f --titles-sheet 2 --titles-open 1 --titles-outcome opened-app-only --grab-after-ms 2500
    g ts18-not-opened              $s $f --titles-sheet 0 --titles-open 0 --titles-outcome not-sent:gone --grab-after-ms 2500
    g ts19-not-confirmed           $s $f --titles-sheet 0 --titles-open 0 --titles-outcome unknown:timeout --grab-after-ms 2500
    g ts20-tv-busy                 $s $f --titles-sheet 0 --titles-open 0 --titles-outcome refused:busy --grab-after-ms 2500
    g ts21-recents                 $s --titles-tab recents --titles-opened $late
    g ts22-recents-no-pictures     $s --titles-tab recents --titles-art none $late
    g ts23-recents-remove          $s --titles-tab recents --titles-hold 3 $late
    g ts24-recents-tv-off          $s --titles-tab recents --tv-power off $late
    g ts25-recents-empty           $s --titles-tab recents --titles-empty $late
    g ts26-recents-reopening       $s --titles-tab recents --titles-reopen 3 --titles-outcome never --grab-after-ms 1900
    g ts27-tv-opened-earlier       --caps all --tv-titles --tab tv --titles-opened $late
    g ts28-lights-three-pages      --caps all --tv-titles
    # Thirty results (the contract's most) for a long saga: the list at its top, flicked part-way,
    # at its end, and with the keyboard raised over it. The fixtures answer thirty to "star".
    g ts29-results-thirty          $s --titles-type 'star wars' --titles-find $late
    g ts30-results-thirty-scrolled $s --titles-type 'star wars' --titles-find --titles-scroll 9 $late
    g ts31-results-thirty-end      $s --titles-type 'star wars' --titles-find --titles-scroll 29 $late
    g ts32-results-thirty-keyboard $s --titles-type 'star wars' --titles-find --titles-scroll 9 --titles-keyboard up $late
    # A long description: folded with MORE, unfolded with LESS (its top, then the sheet's end), and
    # a title with none.
    g ts33-sheet-description-more  $s --titles-type 'star wars' --titles-find --titles-sheet 0 $late
    g ts34-sheet-description-less  $s --titles-type 'star wars' --titles-find --titles-sheet 0 --titles-more top $late
    g ts35-sheet-description-end   $s --titles-type 'star wars' --titles-find --titles-sheet 0 --titles-more end --grab-after-ms 1900
    g ts36-sheet-no-description    $s --titles-type 'star wars' --titles-find --titles-sheet 5 $late
    # The gateway holds opens after one it could not confirm: the notice and TV IS WORKING, on
    # both tabs and on the sheet; and an open that came back held, back on the Search page.
    g ts37-hold-search             $s --titles-held $late
    g ts38-hold-results            $s $f --titles-held $late
    g ts39-hold-recents            $s --titles-tab recents --titles-held $late
    g ts40-hold-sheet              $s $f --titles-sheet 0 --titles-held $late
    g ts41-hold-after-refused      $s $f --titles-sheet 0 --titles-open 0 --titles-outcome refused:held --grab-after-ms 2500
    # The TV's row said off, the tap went anyway, and the TV itself said it is off.
    g ts42-tv-is-off               $s --titles-tab recents --titles-reopen 3 --tv-power off --titles-outcome refused:tv-off --grab-after-ms 2500
}

bedroom() {
    # 'real' renders show what the runtime and gateway provide. 'design' renders add the bindings
    # with no backend yet (level, scenes, TV) and a mock alarm.
    surface=bedroom; T='2026-12-06T22:42:00'; extra=''
    g 01-design-lights        --caps all
    g 02-design-tv            --caps all --tab tv
    g 03-design-display       --caps all --tab display
    g 07-tv-first-keys        --caps all --tab tv --tv first
    g 09-lights-tones-open    --caps all --tone-open
    g 24-lights-both-on       --caps all --lamps both
    g 25-lights-both-off      --caps all --lamps none
    g 26-lights-room-sending  --caps all --lamps none --state pending --command room
    g 27-lights-room-not-confirmed --caps all --lamps both --state unconfirmed --command room --grab-after-ms 2700
    g 28-lights-offline       --caps all --state offline --no-wake-cover
    g 23-battery-low          --caps real --battery 12
    g 08-tv-extra-keys        --caps all --tab tv --tv extra
    g 04-design-idle          --caps all --phase dim
    g 05-design-sending       --caps all --state pending
    g 06-design-not-confirmed --caps all --state unconfirmed --grab-after-ms 2700
    g 10-real-online          --caps real
    g 11-real-sending         --caps real --state pending
    g 12-real-not-confirmed   --caps real --state unconfirmed --grab-after-ms 2700
    g 13-real-connecting      --caps real --state connecting --no-wake-cover
    g 14-real-offline         --caps real --state offline --no-wake-cover
    g 15-real-unavailable     --caps real --state unavailable
    g 16-real-display         --caps real --tab display
    g 17-real-display-no-brightness --caps real --tab display --no-brightness
    g 18-real-idle            --caps real --phase dim
    g 19-real-time-not-set    --caps real --time unset
    g 21-real-phase-off       --caps real --phase off
    g 22-real-phase-unknown   --caps real --phase unknown
    g 20-legacy               --surface legacy --room bedroom
    # The wake screen: at start-up or a wake with no gateway session yet; the same moment once the
    # session has arrived; and after its time limit with the link still down (limit shortened here,
    # ten seconds on a device). Then the charging bolt beside the battery.
    g 29-wake-coming-online   --caps all --state connecting --grab-after-ms 700
    g 30-wake-handed-to-live  --caps all --state connecting --connect-after-ms 500 --grab-after-ms 1400
    g 31-wake-timed-out-offline --caps all --state offline --wake-limit-ms 600 --grab-after-ms 1600
    g 32-battery-charging     --caps all --battery 46 --charging
    # Lights v4 (2026-12-20): the family room's layout with the ceiling, and a scene saved by holding it: the outline
    # part-way, the sheet, then EVENING SAVED · UNDO in the hint line.
    g 33-v4-lights            --caps all --lamps both --no-wake-cover
    g 34-v4-holding           --caps all --lamps both --no-wake-cover --save-stage holding --save-scene evening
    g 35-v4-confirm           --caps all --lamps both --no-wake-cover --save-stage confirm --save-scene evening
    g 36-v4-saved             --caps all --lamps both --no-wake-cover --save-stage saved --save-scene evening --grab-after-ms 1800
    g 37-v4-not-saved         --caps all --lamps both --no-wake-cover --save-stage notsaved --save-scene evening --grab-after-ms 1800
    tv_keyboard
    tv_titles
}

# The general layouts, each with a room of the invented house whose gateway tells it every name.
twolamps() {
    surface=twolamps; T='2026-12-06T22:42:00'; extra='--no-wake-cover'
    g 01-lights              --caps all --lamps both
    g 02-lights-left         --caps all
    g 03-tones-open          --caps all --lamps both --tone-open
    g 04-tv                  --caps all --tab tv
    g 05-real-lights         --caps real
    g 06-idle                --caps all --phase dim
    g 07-offline             --caps all --state offline
    g 08-sending             --caps all --state pending
    g 09-confirm-save        --caps all --lamps both --save-stage confirm --save-scene unwind
    g 10-saved               --caps all --lamps both --save-stage saved --save-scene unwind --grab-after-ms 1800
    g 11-no-ceiling          --caps all --no-ceiling
    g 12-names-not-told      --caps all --lamps both --no-room-names
}

seasonal() {
    surface=seasonal; T='2026-12-09T19:30:00'; extra='--no-wake-cover'
    g 01-lights              --caps all --lamps both
    g 02-tv                  --caps all --tab tv
    g 03-real-lights         --caps real --lamps both
    g 04-idle                --caps all --phase dim
    g 05-confirm-save        --caps all --lamps both --save-stage confirm --save-scene gallery
    g 06-names-not-told      --caps all --lamps both --no-room-names
    g 07-wake                --caps all --state connecting --grab-after-ms 700
}

manylights() {
    surface=manylights; T='2026-12-09T17:42:00'; extra='--no-wake-cover'
    g 01-lights              --caps all
    g 02-lights-adjusted     --caps all --lamps adjusted
    g 03-light-offline       --caps all --offline-light stove
    g 04-home                --caps all --tab home
    g 05-tv                  --caps all --tab tv
    g 06-idle                --caps all --phase dim
    g 07-confirm-save        --caps all --lamps dinner --save-stage confirm --save-scene supper
    g 08-not-reported        --caps real
    g 09-unavailable         --caps all --state unavailable
}

familyroom() {
    # '--caps all' adds the family room's room-lights binding and the TV; '--caps real' shows what
    # the runtime and gateway provide without them.
    surface=familyroom; T='2026-12-09T19:30:00'; extra=''
    g 01-lights-both-on      --caps all --lamps both
    g 02-tv                  --caps all --tab tv
    g 03-lights-tones-open   --caps all --lamps both --tone-open
    g 04-real-lights         --caps real --lamps both
    g 05-wake                --caps all --state connecting --grab-after-ms 700
    # Lights v4 (2026-12-20): a scene saved by holding it (the outline fills, the sheet, SAVED · UNDO, NOT SAVED).
    g 06-v4-holding          --caps all --lamps both --no-wake-cover --save-stage holding --save-scene chill
    g 07-v4-confirm          --caps all --lamps both --no-wake-cover --save-stage confirm --save-scene chill
    g 08-v4-saved            --caps all --lamps both --no-wake-cover --save-stage saved --save-scene chill --grab-after-ms 1800
    g 09-v4-not-saved        --caps all --lamps both --no-wake-cover --save-stage notsaved --save-scene chill --grab-after-ms 1800
    tv_keyboard
}

kitchen() {
    # '--caps all' adds the kitchen's room-lights binding and the TV, and RupertHome's weather on Home and the resting screen.
    surface=kitchen; T='2026-12-09T17:42:00'; extra=''
    g 01-lights-cooking-active      --caps all
    g 02-lights-dinner-adjusted     --caps all --lamps adjusted
    g 03-lights-all-off             --caps all --lamps none
    g 04-lights-scene-sending       --caps all --state pending --command scene
    g 05-lights-row-sending         --caps all --state pending --command light
    g 06-lights-room-sending        --caps all --state pending --command room
    g 07-lights-scene-not-confirmed --caps all --state unconfirmed --command scene --grab-after-ms 2700
    g 08-lights-row-not-sent        --caps all --state notsent --command light --grab-after-ms 2700
    g 09-lights-room-not-confirmed  --caps all --state unconfirmed --command room --grab-after-ms 2700
    g 10-lights-link-dropped        --caps all --drop-after-ms 400 --grab-after-ms 1200 --no-wake-cover
    g 10b-lights-offline-at-start   --caps all --state offline --no-wake-cover
    g 11-lights-unavailable         --caps all --state unavailable
    g 12-lights-mode-choice         --caps all --mode-open
    g 13-lights-lamp-colours        --caps all --tone-open
    g 14-lights-not-reported        --caps real
    g 15-home                       --caps all --tab home
    g 16-home-no-tv                 --caps real --tab home
    g 17-tv                         --caps all --tab tv
    g 18-display                    --caps all --tab display
    g 19-idle                       --caps all --phase dim
    g 19b-idle-tv-off               --caps all --phase dim --tv-power off
    g 19c-idle-weather-stale        --caps all --phase dim --weather stale
    g 19d-idle-no-weather           --caps all --phase dim --weather none
    g 15b-home-weather-stale        --caps all --tab home --weather stale
    g 20-wake                       --caps all --state connecting --grab-after-ms 700
    g 21-battery-charging           --caps all --battery 46 --charging
    # Lights v4 (2026-12-20): one stack of sliders for the nine lights, a light off at the wall,
    # and a scene saved by holding it (the ring fills, the sheet, DINNER SAVED · UNDO, NOT SAVED, put back).
    v4='--caps all --kitchen-lights 9 --lamps dinner --offline-light stove --no-wake-cover'
    g 22-v4-nine-lights             --caps all --kitchen-lights 9 --lamps dinner --no-wake-cover
    g 23-v4-light-offline           $v4
    g 24-v4-holding                 $v4 --save-stage holding --save-scene dinner
    g 25-v4-confirm                 $v4 --save-stage confirm --save-scene dinner
    g 26-v4-saved                   $v4 --save-stage saved --save-scene dinner --grab-after-ms 1800
    g 27-v4-not-saved               $v4 --save-stage notsaved --save-scene dinner --grab-after-ms 1800
    g 28-v4-put-back                $v4 --save-stage undone --save-scene dinner --grab-after-ms 2600
    g 29-v4-home-saved              $v4 --tab home --save-stage saved --save-scene dinner --grab-after-ms 1800
    g 30-v4-no-saved-scenes         --caps all --kitchen-lights 9 --lamps dinner --no-wake-cover --no-scene-save
    # The recipes sent to the kitchen (recipes-v1, 2026-12-22): Home's key, one that arrives, ticks, steps, the list.
    rc='--caps all --no-wake-cover --grab-after-ms 1200'
    g 31-home-recipes-key           $rc --tab home --recipes list
    g 32-recipe-arrived             $rc --recipes sent
    g 33-recipe-ticked              $rc --recipes ticked
    g 34-recipe-steps               $rc --recipes steps
    g 35-recipe-step-3              $rc --recipes step3
    g 36-recipes-list               $rc --recipes list
    g 37-recipes-removing           $rc --recipes removing
    # SEARCH with the TV's titles (tv-titles-v1), in the kitchen's light look.
    g ts01-recents                  --caps all --tv-titles --tab search --titles-tab recents --grab-after-ms 1600
    g ts02-search-keyboard          --caps all --tv-titles --tab search --titles-type lantern --grab-after-ms 1600
    g ts03-results                  --caps all --tv-titles --tab search --titles-type lantern --titles-find --grab-after-ms 1600
    g ts04-sheet                    --caps all --tv-titles --tab search --titles-type lantern --titles-find --titles-sheet 0 --grab-after-ms 1600
    g ts05-tv-opened-from-here      --caps all --tv-titles --tab tv --titles-opened --grab-after-ms 1600
    tv_keyboard
}

household() {
    # Rupert.Home, each screen in both looks, then the states. The house, its products and prices are
    # the simulator's (FakeHouse.qml, FakeGroceries.qml); no product has a photo here.
    surface=household; T='2026-12-13T16:41:00'; extra='--caps all --no-wake-cover --grab-after-ms 1200'
    for look in dark light; do
        g 01-home-$look               --look $look
        g 02-next-shop-$look          --look $look --open groceries
        g 03-further-down-$look       --look $look --open groceries --scroll 900
        g 20-schedule-$look           --look $look --open schedule
        g 21-schedule-down-$look      --look $look --open schedule --scroll 900
        g 22-past-orders-$look        --look $look --open orders
        g 23-one-order-$look          --look $look --open order
        g 04-one-thing-$look          --look $look --open item
        g 06-add-something-$look      --look $look --open add --type rizo
        g 07-lights-and-tvs-$look     --look $look --open house
        g 08-one-room-$look           --look $look --open room
        g 09-settings-$look           --look $look --tab display
        g 10-resting-$look            --look $look --phase dim
    done
    g 11-home-six-rooms           --rooms 6
    g 13-rupert-away              --open groceries --groceries away
    g 14-no-plan                  --open groceries --groceries none
    g 15-being-made               --open groceries --groceries making
    g 16-scene-pending            --open house --state pending
    g 17-not-confirmed            --open house --state unconfirmed
    g 18-offline                  --state offline
    g 19-no-groceries             --groceries off
    g 24-before-the-tabs          --open groceries --groceries early
    g 25-no-past-orders           --open orders --groceries bare
    # Lights v4 (2026-12-20): a scene saved by holding it, on a room's page, in both looks.
    for look in dark light; do
        g 26-v4-holding-$look     --look $look --open room --save-stage holding --save-scene dinner
        g 27-v4-confirm-$look     --look $look --open room --save-stage confirm --save-scene dinner
        g 28-v4-saved-$look       --look $look --open room --save-stage saved --save-scene dinner --grab-after-ms 2000
    done
    # The list is the Instacart cart (groceries-cart-v1). The cart's rows, prices and the
    # failure's words are the simulator's (FakeGroceries.qml carted()), never a real cart's.
    g 30-cart-home                --groceries cart
    g 31-cart-list                --open groceries --groceries cart
    g 32-cart-list-light          --look light --open groceries --groceries cart
    g 33-cart-further-down        --open groceries --groceries cart --scroll 600
    g 34-cart-ideas-light         --look light --open groceries --groceries cart --scroll 1000
    g 35-cart-send-the-list       --open groceries --groceries cart-listed --scroll 2500
    g 36-cart-emptied-light       --look light --open groceries --groceries cart-empty
    g 37-cart-never-read          --open groceries --groceries cart-never
    g 38-cart-read-failed         --open groceries --groceries cart-failed
    g 39-cart-past-orders         --open orders --groceries cart-empty
    g 40-cart-resting             --phase dim --groceries cart
}

doorbell() {
    # The kitchen pack's doorbell states: doorbell-v1, and
    # the call, doorbell-call-v1, board 2.
    # The simulator's doorbell sends one event shortly after start (--doorbell), then, as the
    # gateway would, the same id with its clip, and the tablet's assembly ends (--doorbell-clip).
    # The clip is the simulator's drawn stand-in (generate-doorbell-clip.py), not a camera image;
    # so is the call's picture (generate-doorbell-call-frame.py). --doorbell-call presses Answer and
    # plays the gateway's part: connecting, live (sound and picture), sound (no picture yet), failed.
    surface=kitchen; T='2026-12-09T17:42:00'; extra='--caps all'
    g 01-ring-clip-loading          --doorbell ring --doorbell-clip loading
    g 02-ring-clip-shown            --doorbell ring --doorbell-clip ready --grab-after-ms 2800
    g 03-ring-no-clip               --doorbell ring --doorbell-clip none
    g 04-ring-over-idle             --doorbell ring --phase dim
    g 05-person-banner-lights       --doorbell person --doorbell-clip ready --doorbell-ago-s 130
    g 06-person-banner-no-clip-yet  --doorbell person
    g 07-person-banner-home         --doorbell person --doorbell-clip ready --doorbell-ago-s 400 --tab home
    g 08-person-banner-tv           --doorbell person --doorbell-clip ready --doorbell-ago-s 400 --tab tv
    g 09-call-connecting            --doorbell ring --doorbell-call connecting --doorbell-call-seconds 4 --grab-after-ms 1200
    g 10-call-live                  --doorbell ring --doorbell-call live --doorbell-call-seconds 12 --grab-after-ms 1500
    g 11-call-sound-only            --doorbell ring --doorbell-call sound --doorbell-call-seconds 7 --grab-after-ms 1200
    g 12-call-failed                --doorbell ring --doorbell-call failed --doorbell-call-reason timeout --grab-after-ms 1200
}

[ -z "$OWN" ] || . "$OWN"
"$ROOM"
