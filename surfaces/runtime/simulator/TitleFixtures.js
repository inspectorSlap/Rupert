.pragma library
// The simulator's titles (tv-titles-v1), for renders and pack tests only: never in a device
// build. Every title is invented and every picture is a drawn stand-in
// (generate-title-art.py): no real title, no real artwork.
//
// Why not protocol/schemas/generated/fake_responses.js: it carries one example of each frame
// (two results, two recents), too few for the page's states, and the contract's examples are
// its own. The shapes here are the contract's all the same: test_title_fixtures.py checks every
// frame built from this file with the generated validators.
//
// A ref and a thumb are opaque handles (16 to 24 characters); they name nothing.
// `art`, `results`, `many` and `opened` are each one JSON value, so that test can read them.

// handle -> the stand-in picture, a poster (2:3) except the one that says still (16:9).
var art = {
    "thKeepers00000001": "qrc:/simulator/title-art/keepers.jpg",
    "thLanternfish0002": "qrc:/simulator/title-art/lanternfish.jpg",
    "thTapesStill00004": "qrc:/simulator/title-art/tapes-still.jpg",
    "thWinter000000005": "qrc:/simulator/title-art/winter.jpg",
    "thHarborNine00006": "qrc:/simulator/title-art/harbor.jpg",
    "thSaltmarsh000007": "qrc:/simulator/title-art/saltmarsh.jpg",
    "thCopperHollow008": "qrc:/simulator/title-art/copper.jpg",
    "thMarrowLake00009": "qrc:/simulator/title-art/marrow.jpg",
    "thStarWardens0001": "qrc:/simulator/title-art/keepers.jpg",
    "thStarWardens0002": "qrc:/simulator/title-art/lanternfish.jpg",
    "thStarWardens0003": "qrc:/simulator/title-art/winter.jpg",
    "thStarWardens0004": "qrc:/simulator/title-art/harbor.jpg",
    "thStarWardens0006": "qrc:/simulator/title-art/saltmarsh.jpg",
    "thStarWardens0007": "qrc:/simulator/title-art/copper.jpg",
    "thStarWardens0008": "qrc:/simulator/title-art/marrow.jpg",
    "thStarWardens0009": "qrc:/simulator/title-art/keepers.jpg",
    "thStarWardens0010": "qrc:/simulator/title-art/lanternfish.jpg",
    "thStarWardens0012": "qrc:/simulator/title-art/winter.jpg",
    "thStarWardens0013": "qrc:/simulator/title-art/harbor.jpg",
    "thStarWardens0014": "qrc:/simulator/title-art/saltmarsh.jpg",
    "thStarWardens0015": "qrc:/simulator/title-art/copper.jpg",
    "thStarWardens0016": "qrc:/simulator/title-art/marrow.jpg",
    "thStarWardens0018": "qrc:/simulator/title-art/keepers.jpg",
    "thStarWardens0019": "qrc:/simulator/title-art/lanternfish.jpg",
    "thStarWardens0020": "qrc:/simulator/title-art/winter.jpg",
    "thStarWardens0022": "qrc:/simulator/title-art/harbor.jpg",
    "thStarWardens0023": "qrc:/simulator/title-art/saltmarsh.jpg",
    "thStarWardens0024": "qrc:/simulator/title-art/copper.jpg",
    "thStarWardens0025": "qrc:/simulator/title-art/marrow.jpg",
    "thStarWardens0026": "qrc:/simulator/title-art/keepers.jpg",
    "thStarWardens0028": "qrc:/simulator/title-art/lanternfish.jpg",
    "thStarWardens0029": "qrc:/simulator/title-art/winter.jpg"
};

// What the catalogue answers to a search that finds something (any words but the ones `many`
// answers): six titles. A title with no thumbnail, one whose picture is a still, one in a
// library server, one offer that opens only the app, one with no description, and one that none
// of the household's services has.
var results = [
    {"title": "The Lantern Keepers", "year": 2023, "kind": "series", "description": "Three keepers tend a light that no chart has ever shown.",
     "thumb": "thKeepers00000001",
     "offers": [{"ref": "rfKeepersHulu0001", "service": "app_hulu", "link": true}, {"ref": "rfKeepersNflx0002", "service": "app_netflix", "link": true},
                {"ref": "rfKeepersPrime003", "service": "app_prime", "link": true}]},
    {"title": "Lanternfish", "year": 2019, "kind": "movie", "description": "A survey crew follows a glow to the bottom of the trench.",
     "thumb": "thLanternfish0002", "offers": [{"ref": "rfLanternfish0004", "service": "app_netflix", "link": true}]},
    {"title": "Lantern Street", "year": 2021, "kind": "series", "description": "One street, forty doors, and a market that opens after dark.",
     "thumb": null, "offers": [{"ref": "rfStreetHbo000005", "service": "app_hbo", "link": true}, {"ref": "rfStreetDisney006", "service": "app_disney", "link": false}]},
    {"title": "The Lantern Tapes", "year": 2016, "kind": "movie", "description": "A box of home recordings rewrites a family story.",
     "thumb": "thTapesStill00004",
     "offers": [{"ref": "rfTapesYoutube007", "service": "app_youtube", "link": true}, {"ref": "rfTapesPlexAttic8", "service": "app_plex", "link": true, "label": "Attic", "tags": "4K · HDR · BLU-RAY · 58 MBPS"}]},
    {"title": "A Lantern for Winter", "year": 1998, "kind": "movie", "description": "A village keeps one window lit until the thaw.",
     "thumb": "thWinter000000005", "offers": []},
    {"title": "Lantern Hollow", "year": null, "kind": "series", "description": "", "thumb": null,
     "offers": [{"ref": "rfHollowPrime0009", "service": "app_prime", "link": true}]}
];

// What it answers to a search for a long saga (words with "star" in them: `answer`): thirty
// titles, the most the contract carries, the ones on the household's services first, as the
// gateway orders them. An invented saga of nine films, two side stories, a dozen series and the
// rest; the stand-in pictures are the same seven posters in turn. The first has a description
// near the contract's 600 units; some have none; some have no picture; the last five are on none
// of the household's services.
var many = [
    {"title": "Star Wardens", "year": 1979, "kind": "movie", "description": "Nine wardens keep the last charted lane between two suns open for the ore fleets, until a survey ship comes back from the dark side of the Ember Gate carrying a map nobody drew. The first film of the saga: a rookie pilot, a quartermaster who has stopped counting, and a lighthouse keeper who talks to the stars and sometimes gets an answer. Restored from the original negative, with the long cut of the harbour sequence and the ending the studio asked for, both, one after the other, so you can decide which of them is true.", "thumb": "thStarWardens0001", "offers": [{"ref": "rfStar01Disney000", "service": "app_disney", "link": true}, {"ref": "rfStar01Plex00000", "service": "app_plex", "link": true, "label": "Attic"}]},
    {"title": "Star Wardens: The Ember Gate", "year": 1982, "kind": "movie", "description": "The wardens follow the map through the Ember Gate and find the lane already kept by someone else, with rules of their own and no patience for visitors.", "thumb": "thStarWardens0002", "offers": [{"ref": "rfStar02Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Return of the Tide", "year": 1985, "kind": "movie", "description": "The lane closes for a season, and the fleet has to come home the slow way.", "thumb": "thStarWardens0003", "offers": [{"ref": "rfStar03Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: The First Lantern", "year": 1999, "kind": "movie", "description": "How the first warden lit the first light, and what it cost.", "thumb": "thStarWardens0004", "offers": [{"ref": "rfStar04Prime0000", "service": "app_prime", "link": false}, {"ref": "rfStar04Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Clouded Moons", "year": 2002, "kind": "movie", "description": "Two moons, one harbour, and a fog that does not lift.", "thumb": null, "offers": [{"ref": "rfStar05Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: The Quiet Fleet", "year": 2005, "kind": "movie", "description": "", "thumb": "thStarWardens0006", "offers": [{"ref": "rfStar06Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: A Light Wakes", "year": 2015, "kind": "movie", "description": "A scavenger finds a lamp that still knows the old signals.", "thumb": "thStarWardens0007", "offers": [{"ref": "rfStar07Hulu00000", "service": "app_hulu", "link": true}, {"ref": "rfStar07Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: The Last Keeper", "year": 2017, "kind": "movie", "description": "The keeper is asked to teach, and would rather not.", "thumb": "thStarWardens0008", "offers": [{"ref": "rfStar08Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Tide of Suns", "year": 2019, "kind": "movie", "description": "Every lane opens at once. Somebody has to choose which to keep.", "thumb": "thStarWardens0009", "offers": [{"ref": "rfStar09Disney000", "service": "app_disney", "link": true}]},
    {"title": "Ember Run: A Star Wardens Story", "year": 2016, "kind": "movie", "description": "The crew that carried the first map, and did not come back with it.", "thumb": "thStarWardens0010", "offers": [{"ref": "rfStar10Nflx00000", "service": "app_netflix", "link": true}, {"ref": "rfStar10Disney000", "service": "app_disney", "link": true}]},
    {"title": "Quartermaster: A Star Wardens Story", "year": 2018, "kind": "movie", "description": "Before she stopped counting.", "thumb": null, "offers": [{"ref": "rfStar11Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: The Lane Wars", "year": 2008, "kind": "series", "description": "Seven seasons of the long quarrel over who keeps the lights.", "thumb": "thStarWardens0012", "offers": [{"ref": "rfStar12Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Harbour Watch", "year": 2014, "kind": "series", "description": "A small station, a short-handed crew, and a great deal of weather.", "thumb": "thStarWardens0013", "offers": [{"ref": "rfStar13Disney000", "service": "app_disney", "link": true}]},
    {"title": "The Pilot of Marrow Deep", "year": 2019, "kind": "series", "description": "A lone pilot takes one passenger and far too many questions.", "thumb": "thStarWardens0014", "offers": [{"ref": "rfStar14Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Second Signal", "year": 2021, "kind": "series", "description": "Somebody is answering the lamps. Nobody admits to sending.", "thumb": "thStarWardens0015", "offers": [{"ref": "rfStar15Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: The Ledger", "year": 2022, "kind": "series", "description": "The quartermaster's books, read by people who should not have them.", "thumb": "thStarWardens0016", "offers": [{"ref": "rfStar16Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Tin Kite", "year": 2023, "kind": "series", "description": "A cadet, a kite, and the one lane the charts leave out.", "thumb": null, "offers": [{"ref": "rfStar17Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Visions", "year": 2021, "kind": "series", "description": "Short films from nine studios, each with its own idea of the dark.", "thumb": "thStarWardens0018", "offers": [{"ref": "rfStar18Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Tales of the Tide", "year": 2022, "kind": "series", "description": "Six short stories from the years between the films.", "thumb": "thStarWardens0019", "offers": [{"ref": "rfStar19Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: Young Keepers", "year": 2023, "kind": "series", "description": "The lamp school, and the class that keeps losing its teacher.", "thumb": "thStarWardens0020", "offers": [{"ref": "rfStar20Disney000", "service": "app_disney", "link": true}]},
    {"title": "Star Wardens: The Holiday Signal", "year": 1978, "kind": "movie", "description": "The one the wardens would rather you did not ask about.", "thumb": null, "offers": [{"ref": "rfStar21Yt0000000", "service": "app_youtube", "link": true}]},
    {"title": "Star Wardens: The Making of the Ember Gate", "year": 1983, "kind": "movie", "description": "How the gate was built, out of a hangar door and patience.", "thumb": "thStarWardens0022", "offers": [{"ref": "rfStar22Prime0000", "service": "app_prime", "link": true}, {"ref": "rfStar22Yt0000000", "service": "app_youtube", "link": true}]},
    {"title": "Lamplight: Forty Years of Star Wardens", "year": 2019, "kind": "movie", "description": "The people who made it, on what they would do differently.", "thumb": "thStarWardens0023", "offers": [{"ref": "rfStar23Hbo000000", "service": "app_hbo", "link": false}]},
    {"title": "Star Wardens: The Animated Lanes", "year": 1985, "kind": "series", "description": "Saturday mornings, two suns, one very patient lamp.", "thumb": "thStarWardens0024", "offers": [{"ref": "rfStar24Plex00000", "service": "app_plex", "link": true, "label": "Attic"}]},
    {"title": "Brick Wardens: The Small Fleet", "year": 2020, "kind": "series", "description": "The saga again, a good deal shorter and somewhat sillier.", "thumb": "thStarWardens0025", "offers": [{"ref": "rfStar25Nflx00000", "service": "app_netflix", "link": true}]},
    {"title": "Star Wardens: Concert of Suns", "year": 2018, "kind": "movie", "description": "The score, played through, with the films behind the orchestra.", "thumb": "thStarWardens0026", "offers": []},
    {"title": "Star Wardens: The Lost Reel", "year": 1980, "kind": "movie", "description": "", "thumb": null, "offers": []},
    {"title": "Wardens of the Star Road", "year": 1962, "kind": "series", "description": "The serial the saga borrowed its lamps from.", "thumb": "thStarWardens0028", "offers": []},
    {"title": "Star Wardens: Keepers' Cut", "year": 1997, "kind": "movie", "description": "The first film again, with the changes nobody asked for.", "thumb": "thStarWardens0029", "offers": []},
    {"title": "Star Wardens Uncharted", "year": null, "kind": "series", "description": "", "thumb": null, "offers": []}
];

// What was opened from this room, newest first: `ago` is minutes before now. One is kept, two
// have no thumbnail, one is in a library server.
var opened = [
    {"ref": "rfKeepersHulu0001", "title": "The Lantern Keepers", "year": 2023, "kind": "series", "service": "app_hulu", "ago": 1, "keep": false, "thumb": "thKeepers00000001"},
    {"ref": "rfRecentHarbor010", "title": "Harbor Nine", "year": 2024, "kind": "series", "service": "app_netflix", "ago": 135, "keep": true, "thumb": "thHarborNine00006"},
    {"ref": "rfRecentOrbit0011", "title": "Quiet Orbit", "year": 2022, "kind": "movie", "service": "app_prime", "ago": 1560, "keep": false, "thumb": null},
    {"ref": "rfRecentMarsh0012", "title": "Saltmarsh Road", "year": 2020, "kind": "series", "service": "app_hbo", "ago": 3000, "keep": false, "thumb": "thSaltmarsh000007"},
    {"ref": "rfTapesYoutube007", "title": "The Lantern Tapes", "year": 2016, "kind": "movie", "service": "app_youtube", "ago": 3180, "keep": false, "thumb": "thTapesStill00004"},
    {"ref": "rfRecentCopper013", "title": "Copper Hollow", "year": 2021, "kind": "series", "service": "app_disney", "ago": 7200, "keep": false, "thumb": "thCopperHollow008"},
    {"ref": "rfRecentMarrow014", "title": "Marrow Lake", "year": 2022, "kind": "series", "service": "app_prime", "ago": 8640, "keep": false, "thumb": "thMarrowLake00009"},
    {"ref": "rfRecentKite00015", "title": "Tin Kite Summer", "year": null, "kind": "movie", "service": "app_plex", "ago": 12960, "keep": false, "thumb": null, "label": "Attic"}
];

// The gateway's UTC second, `minutes` before `now` (a Date).
function utc(now, minutes) {
    return new Date(now.getTime() - minutes * 60000).toISOString().replace(/\.\d+Z$/, "Z")
}
// The recents as tv_titles carries them.
function recent(now) {
    var out = []
    for (var i = 0; i < opened.length; ++i) {
        var o = opened[i]
        var row = { ref: o.ref, title: o.title, year: o.year, kind: o.kind, service: o.service, at: utc(now, o.ago), keep: o.keep, thumb: o.thumb }
        if (o.label !== undefined) row.label = o.label
        out.push(row)
    }
    return out
}
// The catalogue's answer to these words: the long saga for words with "star" in them, the six
// titles for any others.
function answer(text) {
    return /star/i.test(String(text)) ? many : results
}
// The offer or recent a ref names, as { title, year, kind, service, thumb [, label] }, or null.
function byRef(ref) {
    var lists = [results, many]
    for (var l = 0; l < lists.length; ++l) for (var i = 0; i < lists[l].length; ++i) for (var k = 0; k < lists[l][i].offers.length; ++k) {
        var o = lists[l][i].offers[k]
        if (o.ref === ref) {
            var found = { title: lists[l][i].title, year: lists[l][i].year, kind: lists[l][i].kind, service: o.service, thumb: lists[l][i].thumb }
            if (o.label !== undefined) found.label = o.label
            return found
        }
    }
    for (var r = 0; r < opened.length; ++r) if (opened[r].ref === ref) {
        var was = { title: opened[r].title, year: opened[r].year, kind: opened[r].kind, service: opened[r].service, thumb: opened[r].thumb }
        if (opened[r].label !== undefined) was.label = opened[r].label
        return was
    }
    return null
}
