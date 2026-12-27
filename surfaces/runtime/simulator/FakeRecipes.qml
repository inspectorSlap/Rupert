import QtQuick
// Simulator stand-in for RecipesCapability (runtime/household.h), with the same names. The recipes are made up here.
QtObject {
    id: fake
    property var recipes: undefined
    property var sent: ({})
    property var full: ({})
    property string missing: ""
    property string page: "gateway.local:9459"
    property bool enabled: recipes !== undefined
    property bool answers: true             // false: a recipe asked for is never answered
    property var asked: []                  // "fetch id" and "remove id", in order
    property int number: 0
    readonly property string chicken: "r00000000000000a1"
    property var kept: ({
        r00000000000000a1: { rev: 1, name: "Lemon chicken with potatoes and green beans", serves: "Serves 4", time: "55 min",
            ingredients: ["For the pan:", "1½ lb small potatoes, halved", "¾ lb green beans, trimmed", "3 tbsp olive oil", "1½ tsp salt", "For the chicken:", "8 bone-in chicken thighs", "2 lemons, one of them for its juice and the other cut into thin slices", "4 cloves garlic, sliced", "2 tsp dried oregano", "½ tsp black pepper", "1 handful parsley, chopped"],
            steps: ["Heat the oven to 425°F. Put the potatoes on a sheet pan with 2 tbsp of the oil and 1 tsp of the salt, and roast for 15 minutes.", "Mix the juice of 1 lemon with the garlic, oregano, pepper and the rest of the oil and salt. Turn the chicken in it.",
                    "Set the chicken on top of the potatoes, skin side up. Roast for 20 minutes.", "Tuck the lemon slices and the green beans around the chicken, and roast until the chicken reaches 165°F, about 15 minutes.", "Rest for 5 minutes, scatter the parsley over and serve from the pan."] },
        r00000000000000b2: { rev: 1, name: "Buttermilk pancakes", serves: "", time: "", ingredients: ["2 cups flour", "2 cups buttermilk", "2 eggs"], steps: [] },
        r00000000000000c3: { rev: 1, name: "Turkey chili", serves: "Serves 6", time: "1 hr 20 min", ingredients: ["1 lb ground turkey", "2 cans beans"], steps: ["Brown the turkey.", "Add the beans and simmer for an hour."] }
    })
    property var days: ({ r00000000000000a1: "2026-12-09T21:10:00Z", r00000000000000b2: "2026-12-06T15:00:00Z", r00000000000000c3: "2026-11-24T23:00:00Z" })
    function tell() {
        var out = []
        for (var id in kept) { var r = kept[id]; out.push({ id: id, rev: r.rev, name: r.name, serves: r.serves, time: r.time, ingredients: r.ingredients.length, steps: r.steps.length, shown: days[id] }) }
        recipes = out
    }
    function reset() { recipes = undefined; sent = {}; full = {}; missing = ""; asked = []; number = 0; answers = true }
    function send(id, ago) { tell(); number += 1; sent = { id: id, n: number, ago: ago === undefined ? 1 : ago } }
    function fetch(id) {
        if (!enabled || !kept[id]) return false
        asked = asked.concat(["fetch " + id])
        if (!answers) return true
        var all = {}, r = kept[id]
        for (var k in full) all[k] = full[k]
        all[id] = { id: id, rev: r.rev, name: r.name, serves: r.serves, time: r.time, ingredients: r.ingredients, steps: r.steps }
        full = all
        return true
    }
    function remove(id) {
        if (!enabled) return false
        asked = asked.concat(["remove " + id])
        var left = {}
        for (var k in kept) if (k !== id) left[k] = kept[k]
        var was = kept; kept = left; tell(); kept = was
        return true
    }
}
