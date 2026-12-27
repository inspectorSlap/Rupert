"""Every purchase here is made up."""
import unittest
from datetime import date, timedelta

from weekly_needs import assess, findings, keeps, needs, parse, replay, score, second_trips

START = date(2026, 1, 1)
WEEKLY = range(0, 70, 7)


def bought(name, offsets, quantity=1, unit="each", paid=None, regular=None):
    return parse([{"day": on(d).isoformat(), "name": name, "product_key": name.lower(), "quantity": str(quantity),
                   "unit": unit, "paid_cents": paid, "regular_cents": regular} for d in offsets])


def on(offset):
    return START + timedelta(days=offset)


class Score(unittest.TestCase):
    def test_needs_a_pattern(self):
        self.assertIsNone(score([on(0), on(7)], [1, 1], on(14)))

    def test_is_the_share_of_weeks_it_was_bought_in(self):
        self.assertAlmostEqual(score([on(0), on(7), on(21)], [0, 1, 0, 1, 1], on(28)), 3 / 6)

    def test_is_lower_when_what_is_at_home_should_outlast_the_week(self):
        days = [on(0), on(28), on(56)]
        self.assertAlmostEqual(score(days, [1] * 9, on(56)) / score(days, [1] * 9, on(77)), 0.5 + 0.5 * 7 / 28)

    def test_gives_up_on_what_is_no_longer_bought(self):
        days = [on(0), on(7), on(14)]
        self.assertIsNotNone(score(days, [1], on(31)))
        self.assertIsNone(score(days, [1], on(32)))


class Needs(unittest.TestCase):
    def test_orders_by_likelihood_and_leaves_out_the_rest(self):
        rows = bought("Milk", WEEKLY) + bought("Rice", [0, 14, 28, 42, 56]) + bought("Cake", [21]) + bought("Salt", [0, 35, 63])
        self.assertEqual([(p["name"], p["status"]) for p in needs(rows, on(70))], [("Milk", "probably"), ("Rice", "maybe")])

    def test_plans_a_weekly_staple_even_the_day_after_it_was_bought(self):
        self.assertEqual(needs(bought("Milk", WEEKLY), on(64))[0]["status"], "probably")

    def test_two_trips_in_a_week_are_one_weeks_amount(self):
        rows = bought("Bananas", list(WEEKLY) + [d + 3 for d in WEEKLY], 1.2, "lb") + bought("Milk", WEEKLY, 2)
        self.assertEqual({p["name"]: p["quantity"] for p in needs(rows, on(77))}, {"Bananas": 2.4, "Milk": 2})
        self.assertEqual({p["name"]: (p["weeks_bought"], p["weeks"]) for p in assess(rows, on(70))}, {"Bananas": (11, 11), "Milk": (10, 11)})

    def test_counts_that_days_purchase_and_ignores_later_ones(self):
        rows = bought("Milk", WEEKLY)
        self.assertEqual(assess(rows, on(63))[0]["days_since"], 0)
        self.assertEqual(assess(rows, on(62))[0]["last_bought"], on(56).isoformat())

    def test_prices_are_per_unit_and_usual_means_off_sale(self):
        rows = bought("Tea", list(WEEKLY)[:8], 2, paid="1000") + bought("Tea", list(WEEKLY)[8:], 2, paid="600", regular="1000")
        pick = needs(rows, on(70))[0]
        self.assertEqual((pick["usual_cents"], pick["best_cents"], pick["times_on_sale"]), (500, 300, 2))
        self.assertIsNone(needs(bought("Milk", WEEKLY), on(70))[0]["usual_cents"])


class Stock(unittest.TestCase):
    rows = bought("Broth", WEEKLY) + bought("Broth", [70], 6)

    def status(self, day):
        return assess(self.rows, on(day))[0]["status"]

    def test_a_big_purchase_is_not_suggested_again_until_it_is_nearly_gone(self):
        self.assertEqual([self.status(d) for d in (71, 77, 105, 106, 112, 126)], ["stocked"] * 3 + ["probably"] * 3)

    def test_the_weeks_it_covered_still_count_as_weeks_it_was_wanted(self):
        self.assertGreater(assess(self.rows, on(112))[0]["score"], 0.9)
        self.assertEqual(assess(self.rows, on(112))[0]["weeks_bought"], 11)

    def test_three_times_the_usual_is_stock_and_twice_is_not(self):
        self.assertEqual(assess(bought("Black Beans", WEEKLY, 2) + bought("Black Beans", [70], 5), on(71))[0]["status"], "probably")
        self.assertEqual(assess(bought("Black Beans", WEEKLY, 2) + bought("Black Beans", [70], 6), on(71))[0]["status"], "stocked")


    def test_nothing_that_perishes_is_ever_stock(self):
        for name in ("Avocado", "Milk", "Chicken Breast", "Frozen Rice", "Something New"):
            self.assertEqual(assess(bought(name, WEEKLY) + bought(name, [70], 9), on(71))[0]["status"], "probably", name)

    def test_knows_what_keeps_and_doubts_the_rest(self):
        for name in ("Sample Vegetable Broth", "Penne Pasta", "Sample Black Beans", "Sample White Rice", "Diced Tomatoes", "Pizza Sauce", "Paper Towels", "Tuna, Chunk, in Water", "Chunk Chicken Breast in Water", "Wheat Crackers", "Sample K-Cup Pods"):
            self.assertTrue(keeps(name), name)
        for name in ("Grape Tomatoes", "Green Beans", "Sugar Snap Peas", "Honey Ham", "Mustard Greens", "Flour Tortillas", "Chicken Noodle Soup", "Salsa", "Coconut Milk", "Chicken and Brown Rice Bowl", "Fresh Pasta", "Olive Oil Focaccia", "Oatmeal Cookies", "Whole Milk", "Steamed Rice", "Microwave Rice", "Rice Pudding", "Chicken Soup Dumplings", "Pasta Salad", "Coffee Ice Cream", "Coffee Cake", "Cheese Crackers", "Pizza Dough", "Cauliflower Rice", "Watermelon", "Chicken Breast", "Bananas", "Sample Yogurt", ""):
            self.assertFalse(keeps(name), name)


class Replay(unittest.TestCase):
    def test_judges_every_day_with_a_whole_week_after_it(self):
        out = replay(bought("Milk", WEEKLY))
        self.assertEqual((out["weeks"], out["levels"]["probably"]), (16, {"planned": 16, "bought": 16}))
        self.assertEqual((out["caught"], out["bought_again"]), (16, 16))

    def test_plans_only_from_what_came_before(self):
        out = replay(bought("Milk", WEEKLY) + bought("Figs", [49, 56, 63]))
        self.assertEqual(out["levels"]["probably"]["planned"] + out["levels"]["maybe"]["planned"], out["caught"])
        self.assertLess(out["caught"], out["bought_again"])


class Findings(unittest.TestCase):
    def test_hands_over_every_product_and_the_latest_orders(self):
        rows = bought("Milk", WEEKLY) + bought("Cake", [21]) + bought("Salt", [0, 35, 63]) + bought("Figs", [0, 7, 14])
        out = findings(rows, on(70))
        self.assertEqual({p["name"]: p["status"] for p in out["products"]}, {"Milk": "probably", "Salt": "unlikely", "Figs": "stopped", "Cake": "few"})
        self.assertEqual([p["ref"] for p in out["products"]], ["p1", "p2", "p3", "p4"])
        self.assertEqual([o["day"] for o in out["recent_orders"]], [on(d).isoformat() for d in (42, 49, 56, 63)])
        self.assertEqual(out["recent_orders"][0]["refs"], ["p1"])

    def test_knows_nothing_later(self):
        self.assertEqual(len(findings(bought("Milk", WEEKLY) + bought("Salt", [63]), on(62))["products"]), 1)

    def test_counts_second_trips_and_what_they_repeat(self):
        rows = bought("Milk", [0, 3, 14]) + bought("Eggs", [3, 14])
        self.assertEqual(second_trips(rows), {"count": 1, "items": 2, "repeated": 1})


if __name__ == "__main__":
    unittest.main()
