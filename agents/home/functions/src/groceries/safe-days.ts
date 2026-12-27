// The most days fresh meat and fish are safe in a refrigerator, whatever Rupert says: USDA's 1 to 2 for raw poultry, ground
// meat and fish, and 3 to 4 for cooked. It only ever shortens what he says. Null for everything else, where a wrong number of
// days costs quality, not health. Pure.
const COOKED = /\b(cooked|roasted|rotisserie|grilled|baked|fried|smoked|bbq|pulled)\b/i;
const KEPT = /\b(frozen|canned|jerky|sticks?|broth|stock|soup|in water|in oil|shelf.stable|sausages?|bacon|ham|salami|pepperoni|prosciutto|nuggets|dumplings?|pizzas?|lasagna|bowls?|meals?|salads?)\b/i;
const POULTRY = /\b(chicken|turkey|duck)\b/i;
const GROUND = /\bground (beef|pork|lamb|veal|bison|meat)\b|\b(beef|turkey|salmon|chicken) (burgers?|patt(y|ies))\b/i;
const FISH = /\b(salmon|cod|tilapia|halibut|tuna|trout|haddock|flounder|sole|swordfish|shrimp|scallops?|mussels|clams|crab|lobster|fish)\b/i;
const MEAT = /\b(beef|pork|steak|roast|lamb|veal)\b/i;

export function safeDays(name: string): number | null {
  if (KEPT.test(name)) return null;
  const any = POULTRY.test(name) || GROUND.test(name) || FISH.test(name);
  if (COOKED.test(name)) return any || MEAT.test(name) ? 4 : null;
  return any ? 2 : null;
}
