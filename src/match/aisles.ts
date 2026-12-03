import { key, singular } from "./words.ts";

/** Store sections, in walking order, with the words that put an item in each. */
const AISLE_WORDS = [
	[
		"produce",
		"apple banana orange lemon lime grape berry strawberry blueberry raspberry blackberry cherry peach pear plum " +
			"mango pineapple melon watermelon cantaloupe kiwi avocado tomato potato onion garlic ginger shallot " +
			"scallion leek carrot celery cucumber pepper jalapeno lettuce romaine spinach kale arugula cabbage broccoli " +
			"cauliflower zucchini squash eggplant mushroom corn pea bean sprout herb cilantro parsley basil mint dill " +
			"thyme rosemary salad greens beet radish asparagus artichoke fennel fruit vegetable veggie produce clementine " +
			"grapefruit pomegranate fig date plantain yam turnip bok choy",
	],
	[
		"dairy & eggs",
		"milk egg butter cheese cheddar mozzarella parmesan feta ricotta brie yogurt yoghurt cream creamer kefir cottage ghee margarine",
	],
	[
		"meat & seafood",
		"chicken beef pork turkey bacon sausage ham steak lamb salmon tuna shrimp fish cod tilapia " +
			"crab lobster scallop prosciutto salami pepperoni hotdog meatball tofu tempeh",
	],
	[
		"bakery",
		"bread bagel baguette roll bun tortilla pita croissant muffin cake pie loaf sourdough naan",
	],
	["frozen", "frozen ice cream popsicle pizza waffle"],
	[
		"pantry",
		"rice pasta spaghetti noodle flour sugar salt oil olive vinegar sauce ketchup mustard mayo mayonnaise " +
			"honey syrup maple jam jelly peanut nut almond walnut pecan cashew cereal oatmeal oats granola soup broth " +
			"stock canned bean lentil chickpea spice cinnamon cumin paprika oregano vanilla baking powder " +
			"yeast chocolate cocoa coffee tea quinoa couscous breadcrumb salsa hummus seasoning soy sriracha",
	],
	["snacks", "chip cracker cookie pretzel popcorn candy snack bar nut trail"],
	[
		"drinks",
		"water seltzer soda juice beer wine sparkling kombucha lemonade drink",
	],
	[
		"household",
		"paper towel toilet tissue napkin trash bag foil wrap ziploc detergent soap dish sponge cleaner bleach " +
			"battery bulb light lightbulb candle filter laundry dryer sheet",
	],
	[
		"personal care",
		"shampoo conditioner toothpaste toothbrush floss deodorant razor lotion sunscreen tampon pad cotton swab qtip mouthwash makeup",
	],
	[
		"pharmacy",
		"vitamin medicine tylenol advil ibuprofen aspirin bandaid bandage allergy pill prescription",
	],
	["baby & pet", "diaper wipe formula litter kibble"],
] as const;

export type Aisle = "other" | (typeof AISLE_WORDS)[number][0];

export const AISLE_ORDER: Aisle[] = [
	...AISLE_WORDS.map(([aisle]) => aisle),
	"other",
];

export const FOOD_AISLES = new Set<Aisle>([
	"bakery",
	"dairy & eggs",
	"drinks",
	"frozen",
	"meat & seafood",
	"pantry",
	"produce",
	"snacks",
]);

const BY_WORD = new Map<string, Aisle>();
for (const [aisle, list] of AISLE_WORDS) {
	for (const word of list.split(" ")) {
		if (!BY_WORD.has(singular(word))) {
			BY_WORD.set(singular(word), aisle);
		}
	}
}

/** Two- and three-word items whose last word would put them in the wrong aisle ("ice cream", "hot dog"). */
const PHRASES = new Map<string, Aisle>(
	(
		[
			["almond butter", "pantry"],
			["baking powder", "pantry"],
			["baking soda", "pantry"],
			["bell pepper", "produce"],
			["black pepper", "pantry"],
			["body wash", "personal care"],
			["cat food", "baby & pet"],
			["black bean", "pantry"],
			["chocolate chip", "pantry"],
			["coconut milk", "pantry"],
			["coffee bean", "pantry"],
			["cream cheese", "dairy & eggs"],
			["dish soap", "household"],
			["dog food", "baby & pet"],
			["dog treat", "baby & pet"],
			["english muffin", "bakery"],
			["espresso bean", "pantry"],
			["green bean", "produce"],
			["half and half", "dairy & eggs"],
			["hand soap", "personal care"],
			["hot dog", "meat & seafood"],
			["hot sauce", "pantry"],
			["ice cream", "frozen"],
			["kidney bean", "pantry"],
			["light bulb", "household"],
			["olive oil", "pantry"],
			["paper towel", "household"],
			["peanut butter", "pantry"],
			["pinto bean", "pantry"],
			["sour cream", "dairy & eggs"],
			["soy sauce", "pantry"],
			["sweet potato", "produce"],
			["toilet paper", "household"],
			["trash bag", "household"],
			["trash can", "household"],
		] satisfies [string, Aisle][]
	).map(([phrase, aisle]) => [key(phrase), aisle]),
);

/** The store section an item belongs in, by phrase, then by its last known word ("dark brown sugar" is sugar). */
export function aisle(text: string | undefined): Aisle {
	const ws = key(text).split(" ").filter(Boolean);
	if (ws[0] === "frozen") {
		return "frozen";
	}
	for (const size of [3, 2]) {
		for (let start = ws.length - size; start >= 0; start--) {
			const hit = PHRASES.get(ws.slice(start, start + size).join(" "));
			if (hit) {
				return hit;
			}
		}
	}
	for (const word of [...ws].reverse()) {
		const hit = BY_WORD.get(word);
		if (hit) {
			return hit;
		}
	}
	return "other";
}
