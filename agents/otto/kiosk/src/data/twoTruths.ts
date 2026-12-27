/**
 * Two Truths and a Lie — Chapter 4 (Otto Lies), part 1. Each round is three statements on one topic:
 * two true, one Otto's lie. The truths are picked to SOUND fake and the lies to sound right (the
 * skill is: don't judge a claim by how weird it sounds). Every statement carries a one-line "how we
 * know", shown on the reveal — that's where the learning is.
 *
 * Hand-written, not generated: a made-up "truth" that is actually false is the one thing this game
 * must never teach. The order of statements here
 * doesn't matter; the game shuffles them.
 *
 * Unlike riddles, the lie ships with the kiosk (the round has to reveal instantly, offline too).
 */
export interface Claim {
  text: string;
  truth: boolean;
  why: string;
}

export interface TruthRound {
  id: string;
  topic: string;
  claims: [Claim, Claim, Claim];
}

const T = (text: string, why: string): Claim => ({ text, truth: true, why });
const L = (text: string, why: string): Claim => ({ text, truth: false, why });

export const TWO_TRUTHS: TruthRound[] = [
  /* ── animals ── */
  { id: 'a01', topic: 'Animals', claims: [
    T('An octopus has three hearts.', 'Two pump blood through its gills, one pumps it around the body.'),
    T('A shrimp’s heart is in its head.', 'It sits in the front section of its body, where its head and chest are joined.'),
    L('A goldfish can only remember things for three seconds.', 'Experiments show goldfish remember things for months — they can even be trained.'),
  ] },
  { id: 'a02', topic: 'Animals', claims: [
    T('Wombat poop is shaped like cubes.', 'Their intestines squeeze it into cubes, which don’t roll away from the rocks they leave it on.'),
    T('A group of flamingos is called a “flamboyance”.', 'It’s the real name — flamboyant means showy and colorful.'),
    L('Bats are blind.', 'Bats can see. Many also use echolocation, but that’s on top of their eyes, not instead.'),
  ] },
  { id: 'a03', topic: 'Animals', claims: [
    T('Sea otters hold hands while they sleep.', 'Holding on keeps them from drifting apart on the water.'),
    T('Koalas sleep around 18 to 22 hours a day.', 'Eucalyptus leaves give them very little energy, so they rest most of the day.'),
    L('Ostriches bury their heads in the sand when they’re scared.', 'They don’t. They lower their heads to turn their eggs in the nest, which looks like it from far away.'),
  ] },
  { id: 'a04', topic: 'Animals', claims: [
    T('Elephants can’t jump.', 'Their legs are built to hold up huge weight; all four feet are never off the ground at once.'),
    T('A hummingbird’s heart can beat over 1,000 times a minute.', 'Hovering takes a LOT of energy; its heart races to keep up.'),
    L('Camels store water in their humps.', 'The humps are fat. It gives them energy when food is short.'),
  ] },
  { id: 'a05', topic: 'Animals', claims: [
    T('Butterflies taste with their feet.', 'Taste sensors on their feet tell them if a leaf is good for laying eggs.'),
    T('Polar bears have black skin under their white fur.', 'Black skin soaks up the sun’s heat. The fur isn’t even really white — it’s clear.'),
    L('Dogs only see in black and white.', 'Dogs see colors — mostly blues and yellows. Red and green look alike to them.'),
  ] },
  { id: 'a06', topic: 'Animals', claims: [
    T('Crows can recognize a human face and remember it for years.', 'Scientists in masks found crows still scolded the “dangerous” mask years later.'),
    T('Starfish don’t have a brain.', 'They have a ring of nerves instead, and an eye at the tip of each arm.'),
    L('Bulls charge at a red cape because the color red makes them angry.', 'Bulls can’t tell red from green. It’s the cape’s movement they charge.'),
  ] },
  { id: 'a07', topic: 'Animals', claims: [
    T('An axolotl can regrow a lost leg — and even parts of its heart.', 'It’s one of the best regrowers known; scientists study it to learn how.'),
    T('Sharks were around before trees.', 'Sharks go back about 450 million years; the first trees about 385 million.'),
    L('A chameleon changes color mainly to match whatever it’s sitting on.', 'Mostly it changes color to show its mood, warm up, cool down, or signal other chameleons.'),
  ] },
  { id: 'a08', topic: 'Animals', claims: [
    T('Penguins have knees.', 'They’re hidden up inside their feathers, so their legs look short.'),
    T('A kangaroo can’t hop backwards.', 'Its big tail and long feet make going backwards nearly impossible.'),
    L('Porcupines can shoot their quills at an attacker.', 'They can’t shoot them. The quills come loose easily when something touches them.'),
  ] },
  { id: 'a09', topic: 'Bees', claims: [
    T('A honeybee does a “waggle dance” to tell other bees where the flowers are.', 'The angle and length of the dance point the way and give the distance.'),
    T('Honey can stay good to eat for thousands of years if it’s sealed.', 'It’s so sugary and dry that germs can’t grow in it.'),
    L('A honeybee hive dies every winter and starts over in spring.', 'The colony huddles together all winter, shivering to stay warm, and eats its stored honey.'),
  ] },
  { id: 'a10', topic: 'Animals', claims: [
    T('Some frogs freeze solid in winter and come back to life in spring.', 'Wood frogs fill their cells with sugar, which works like antifreeze.'),
    T('The blue whale is the biggest animal that has ever lived — bigger than any dinosaur.', 'It can grow to about 100 feet — longer than a basketball court.'),
    L('Touching a toad gives you warts.', 'Warts come from a human virus. Toads’ bumpy skin just looks like warts.'),
  ] },
  { id: 'a11', topic: 'Animals', claims: [
    T('Owls can’t move their eyes, so they turn their whole head instead.', 'Their eyes are shaped like tubes, fixed in their skulls. Their necks turn about 270°.'),
    T('Some turtles can breathe through their butts.', 'In winter, some turtles take oxygen from the water through their back end.'),
    L('A turtle can crawl out of its shell.', 'The shell is part of its skeleton — its ribs and spine are joined to it.'),
  ] },
  { id: 'a12', topic: 'Animals', claims: [
    T('Male seahorses are the ones that give birth.', 'The female puts her eggs in the male’s pouch, and he carries them until they hatch.'),
    T('A panda spends about half the day eating bamboo.', 'Bamboo has little energy in it, so pandas eat for 10 to 16 hours a day.'),
    L('All snakes lay eggs.', 'Many snakes, like boas and rattlesnakes, give birth to live babies.'),
  ] },
  { id: 'a13', topic: 'Bugs', claims: [
    T('Ants don’t have lungs.', 'Air moves through tiny holes along their bodies instead.'),
    T('A flea can jump more than 100 times its own body length.', 'It stores energy in a springy pad, then lets go all at once.'),
    L('Daddy longlegs are the most venomous spiders, but their fangs are too small to bite you.', 'A myth. Most “daddy longlegs” aren’t even spiders, and none is especially venomous.'),
  ] },
  { id: 'a14', topic: 'Cats', claims: [
    T('Cats can’t taste sweet things.', 'They’re missing the working gene for sweet taste buds.'),
    T('A cat’s whiskers help it tell if it can fit through a gap.', 'Whiskers sense air and touch, so a cat can feel the space around its head.'),
    L('Cats always land on their feet, no matter what.', 'They usually twist to land on their feet, but not always — and falls can still hurt them.'),
  ] },
  { id: 'a15', topic: 'Ocean animals', claims: [
    T('Dolphins sleep with half of their brain at a time.', 'The awake half keeps them breathing and watching for danger.'),
    T('Some sharks have to keep swimming to breathe.', 'Swimming pushes water over their gills. If they stop, they get no oxygen.'),
    L('Whales are a kind of fish.', 'Whales are mammals: they breathe air, are warm-blooded, and feed their babies milk.'),
  ] },
  { id: 'a16', topic: 'Spiders', claims: [
    T('Spiders aren’t insects.', 'Insects have 6 legs and 3 body parts. Spiders have 8 legs and 2 body parts.'),
    T('Spider silk is stronger than steel of the same weight.', 'Weight for weight, some spider silk is tougher than steel.'),
    L('People swallow about 8 spiders a year in their sleep.', 'Made-up. A sleeping person is noisy and shaky — spiders stay away.'),
  ] },
  { id: 'a17', topic: 'Animals', claims: [
    T('Cows have four parts to their stomach.', 'Each part helps break down tough grass a bit more.'),
    T('A snail has thousands of tiny teeth.', 'They’re on a ribbon-like tongue that scrapes up food.'),
    L('A mother bird will abandon its chick if a human touches it.', 'Most birds have a weak sense of smell and keep caring for the chick. (Still best to leave it alone!)'),
  ] },

  /* ── space ── */
  { id: 's01', topic: 'Space', claims: [
    T('A day on Venus is longer than a year on Venus.', 'Venus spins so slowly it goes around the Sun before it turns around once.'),
    T('About 1.3 million Earths could fit inside the Sun.', 'The Sun’s width is about 109 Earths across.'),
    L('You can easily see the Great Wall of China from the Moon with just your eyes.', 'From the Moon you can’t even see whole countries clearly, let alone a wall a few yards wide.'),
  ] },
  { id: 's02', topic: 'Space', claims: [
    T('The footprints on the Moon will probably last for millions of years.', 'There’s no wind or rain on the Moon to wipe them away.'),
    T('Saturn would float in water if you had a bathtub big enough.', 'Saturn is mostly gas, so it’s less dense than water.'),
    L('The Sun is a giant ball of fire, burning like a campfire.', 'Fire needs oxygen. The Sun shines because tiny atoms smash together — nuclear fusion.'),
  ] },
  { id: 's03', topic: 'Space', claims: [
    T('Sunlight takes about 8 minutes to reach Earth.', 'Light is the fastest thing there is, but the Sun is 93 million miles away.'),
    T('Neptune was found with math before anyone saw it in a telescope.', 'Uranus wobbled in its orbit, and math showed where an unseen planet must be pulling it.'),
    L('Mars is red because it’s very hot.', 'Mars is freezing cold. It’s red because its dust is full of rust.'),
  ] },
  { id: 's04', topic: 'Space', claims: [
    T('Space is silent — there’s no sound out there.', 'Sound needs air (or something) to travel through, and space is nearly empty.'),
    T('Astronauts get a little taller in space.', 'Without gravity squashing them, the gaps in their spines spread out.'),
    L('The Moon makes its own light.', 'Moonlight is sunlight bouncing off the Moon.'),
  ] },
  { id: 's05', topic: 'Space', claims: [
    T('A teaspoon of neutron star would weigh around a billion tons.', 'A neutron star squeezes more than the Sun’s mass into a ball about the size of a city.'),
    T('Jupiter’s Great Red Spot is a storm bigger than Earth.', 'It has been raging for at least 150 years — maybe much longer.'),
    L('It’s summer in the USA because that’s when Earth is closest to the Sun.', 'Seasons come from Earth’s tilt. Earth is actually closest to the Sun in early January.'),
  ] },

  /* ── your body ── */
  { id: 'b01', topic: 'Your body', claims: [
    T('Your stomach makes a new lining every few days.', 'The acid would eat through it otherwise, so it keeps replacing it.'),
    T('Babies have more bones than adults.', 'Babies have about 300; many join together as they grow, leaving 206.'),
    L('People only use 10% of their brains.', 'Brain scans show we use all of it — just not every part at the same moment.'),
  ] },
  { id: 'b02', topic: 'Your body', claims: [
    T('You can’t hum while you hold your nose closed.', 'Humming needs air to come out through your nose. Try it!'),
    T('Your heart beats about 100,000 times a day.', 'About 70 beats a minute × 60 minutes × 24 hours.'),
    L('Cracking your knuckles gives you arthritis.', 'Studies — one doctor cracked one hand for 60 years — found no link.'),
  ] },
  { id: 'b03', topic: 'Your body', claims: [
    T('The smallest bone in your body is inside your ear.', 'The stirrup bone is about the size of a grain of rice.'),
    T('Your fingernails grow faster than your toenails.', 'Fingernails grow about 3 times faster.'),
    L('The blood inside your veins is blue until it touches air.', 'Blood is always red. Veins just look blue through your skin.'),
  ] },
  { id: 'b04', topic: 'Your body', claims: [
    T('You’re a little taller in the morning than at night.', 'Standing all day squashes the soft discs in your spine. They spread out again while you sleep.'),
    T('Your body gives off a very faint glow — too dim for eyes to see.', 'Special cameras have photographed it. It’s about 1,000 times too faint for us.'),
    L('Your heart stops for a moment when you sneeze.', 'It doesn’t stop. The pressure change can change its rhythm a tiny bit.'),
  ] },
  { id: 'b05', topic: 'Your body', claims: [
    T('Your heart is about the size of your fist.', 'And it grows as you do, so it stays about fist-sized.'),
    T('The acid in your stomach can dissolve some metals, like zinc.', 'It’s hydrochloric acid — strong stuff. Your stomach lining protects you.'),
    L('Swallowed gum stays in your stomach for seven years.', 'Your body can’t break it down, but it passes through in a few days like everything else.'),
  ] },

  /* ── science ── */
  { id: 'e01', topic: 'Electricity', claims: [
    T('Lightning is hotter than the surface of the Sun.', 'A bolt can reach about 54,000 °F. The Sun’s surface is about 10,000 °F.'),
    T('A bird can sit on a power line without getting shocked.', 'It only touches one wire, so electricity has no path through it to the ground.'),
    L('Lightning never strikes the same place twice.', 'The Empire State Building gets hit about 20 times a year.'),
  ] },
  { id: 'e02', topic: 'Electricity', claims: [
    T('An electric eel can make a shock of more than 600 volts.', 'That’s about five times the voltage of a wall socket.'),
    T('A bulb only lights when its circuit is a complete loop.', 'Electricity has to flow out and back. Any gap stops it — like in your Circuit Lab.'),
    L('In a car during a thunderstorm, the rubber tires are what keep you safe.', 'It’s the metal body: it carries the lightning around you and into the ground.'),
  ] },
  { id: 'e03', topic: 'Magnets', claims: [
    T('Cut a magnet in half and you get two magnets, each with a north and a south.', 'You can keep cutting — every piece still has two poles.'),
    T('Earth is a giant magnet.', 'Its molten iron core makes a magnetic field — that’s what a compass points to.'),
    L('Magnets stick to all metals.', 'Only some metals, like iron and nickel. A magnet won’t stick to aluminum foil or copper.'),
  ] },
  { id: 'e04', topic: 'Science', claims: [
    T('Water boils at a lower temperature on top of a mountain.', 'There’s less air pressing down up high, so water boils more easily.'),
    T('Glass is made from sand.', 'Sand melted at very high heat cools into glass.'),
    L('Diamonds are made from squished coal.', 'Most diamonds formed from carbon deep in the Earth, far below where coal is found.'),
  ] },
  { id: 'e05', topic: 'Science', claims: [
    T('Sound travels about four times faster through water than through air.', 'Water’s molecules are packed closer, so they pass the sound along faster.'),
    T('You see lightning before you hear thunder because light is faster than sound.', 'Count the seconds between them: every 5 seconds is about 1 mile away.'),
    L('If there were no air, a bowling ball would fall faster than a feather.', 'Without air, they fall at exactly the same speed. Astronauts tested it on the Moon.'),
  ] },

  /* ── food ── */
  { id: 'f01', topic: 'Food', claims: [
    T('Bananas are very slightly radioactive.', 'They contain potassium, and a tiny bit of potassium is naturally radioactive. Totally safe.'),
    T('Bananas count as berries, but strawberries don’t.', 'To a botanist, a berry grows from one flower with seeds inside. Strawberries wear their seeds outside.'),
    L('Brown spots on a banana mean it has gone bad.', 'Brown spots mean it’s ripe and sweeter — great for banana bread.'),
  ] },
  { id: 'f02', topic: 'Food', claims: [
    T('Peanuts aren’t nuts.', 'They’re legumes, like beans and peas, and grow underground.'),
    T('Ketchup was once sold as medicine.', 'In the 1830s, a doctor sold tomato ketchup pills for stomach trouble.'),
    L('Eating lots of carrots lets you see in the dark.', 'A story spread in World War II to hide that pilots were using radar. Carrots help healthy eyes, not night vision.'),
  ] },
  { id: 'f03', topic: 'Food', claims: [
    T('A tomato is a fruit.', 'It grows from a flower and has seeds inside — that’s what makes a fruit.'),
    T('Apples float in water.', 'An apple is about a quarter air.'),
    L('Eating sugar makes kids hyper.', 'Careful studies found no difference — even parents who were TOLD their kid had sugar said they were hyper.'),
  ] },

  /* ── history ── */
  { id: 'h01', topic: 'History', claims: [
    T('Cleopatra lived closer in time to the Moon landing than to the building of the Great Pyramid.', 'The pyramid is about 2,500 years older than Cleopatra; the Moon landing was about 2,000 years after her.'),
    T('Oxford University is older than the Aztec Empire.', 'Teaching started at Oxford in 1096. The Aztec city of Tenochtitlan was founded in 1325.'),
    L('Vikings wore helmets with horns on them.', 'No Viking helmet with horns has ever been found. Costume designers for an opera in the 1800s made that up.'),
  ] },
  { id: 'h02', topic: 'History', claims: [
    T('Napoleon was about average height for his time.', 'About 5 ft 7 in. The “short” story came from a mix-up between French and English inches — and cartoons.'),
    T('Ancient Romans loved a sauce made from rotten fish.', 'It was called garum, and they put it on almost everything.'),
    L('People in the Middle Ages thought the Earth was flat.', 'Educated people knew it was round — the ancient Greeks even measured its size.'),
  ] },
  { id: 'h03', topic: 'Landmarks', claims: [
    T('The Eiffel Tower grows about 6 inches taller in summer.', 'Iron expands when it’s hot.'),
    T('The Statue of Liberty used to be shiny copper-brown.', 'Copper turns green in the air over the years, like an old penny left outside.'),
    L('The Great Wall of China was built during one emperor’s lifetime.', 'It was built, rebuilt and extended by many dynasties over about 2,000 years.'),
  ] },
  { id: 'h04', topic: 'Inventions', claims: [
    T('The first video game console for homes came out in 1972.', 'The Magnavox Odyssey — it had no sound and used plastic overlays stuck on the TV.'),
    T('The first computer mouse was made of wood.', 'Douglas Engelbart built it in the 1960s: a wooden box with two wheels.'),
    L('Thomas Edison invented the very first light bulb.', 'Others made light bulbs before him. Edison made one that lasted long enough to be useful.'),
  ] },
  { id: 'h05', topic: 'Long ago', claims: [
    T('Woolly mammoths were still alive when the Great Pyramid was built.', 'A small group survived on an Arctic island until about 4,000 years ago.'),
    T('T. rex lived closer in time to us than to Stegosaurus.', 'About 80 million years separate Stegosaurus and T. rex. T. rex died out 66 million years ago.'),
    L('Cavemen hunted dinosaurs.', 'The dinosaurs died out about 66 million years before the first humans.'),
  ] },

  /* ── planet earth ── */
  { id: 'g01', topic: 'Planet Earth', claims: [
    T('Tiny plants floating in the ocean make about half of Earth’s oxygen.', 'They’re called phytoplankton. Like plants on land, they use sunlight and give off oxygen.'),
    T('Antarctica is a desert.', 'A desert is a place with very little rain or snow — and Antarctica gets hardly any.'),
    L('Mount Everest is the tallest mountain on Earth if you measure from bottom to top.', 'Everest has the highest peak, but Mauna Kea in Hawaii is taller from its base on the sea floor.'),
  ] },
  { id: 'g02', topic: 'Planet Earth', claims: [
    T('Russia has 11 time zones.', 'It stretches almost halfway around the world.'),
    T('Canada has more lakes than the rest of the world put together.', 'Glaciers scraped out millions of lake basins there.'),
    L('Water goes down the drain the opposite way in Australia because of Earth’s spin.', 'In a sink, Earth’s spin is far too weak to matter. The shape of the sink decides.'),
  ] },
  { id: 'g03', topic: 'Planet Earth', claims: [
    T('The Pacific Ocean is bigger than all the land on Earth put together.', 'It covers about a third of the whole planet.'),
    T('The Dead Sea is so salty you float on it without trying.', 'All that salt makes the water denser than you are.'),
    L('The Sahara has always been a desert.', 'About 6,000 years ago it was green, with lakes, hippos and giraffes.'),
  ] },
  { id: 'g04', topic: 'Planet Earth', claims: [
    T('Earth isn’t a perfect ball — it bulges in the middle.', 'Its spin pushes the middle out a little.'),
    T('A year is about 365 and a quarter days, which is why we have leap years.', 'The quarter days add up to one extra day every four years.'),
    L('The Moon is always the same distance from Earth.', 'Its orbit is an oval: it comes about 25,000 miles closer at some times than others.'),
  ] },

  /* ── tech ── */
  { id: 't01', topic: 'Computers', claims: [
    T('One of the first computer “bugs” was a real moth stuck inside a computer.', 'In 1947 engineers found it in a relay and taped it into their logbook.'),
    T('A computer stores everything — pictures, music, games — as just 1s and 0s.', 'Every file is a long list of bits; programs turn them back into what you see and hear.'),
    L('The internet and the World Wide Web are the same thing.', 'The internet is the network. The web is one thing that runs on it — like email and games do too.'),
  ] },
  { id: 't02', topic: 'Computers', claims: [
    T('A phone has more computing power than the computers that guided Apollo 11 to the Moon.', 'Millions of times more.'),
    T('Wi-Fi uses radio waves.', 'The same kind of waves as radio, just at a different frequency.'),
    L('Deleting a file always erases it forever, right away.', 'Usually the computer just marks the space as free. Until it’s written over, the file can often be recovered.'),
  ] },
  { id: 't03', topic: 'Words & symbols', claims: [
    T('The QWERTY keyboard was designed for typewriters.', 'Its layout dates from typewriters in the 1870s.'),
    T('The word “robot” comes from a Czech word for forced work.', 'A 1920 play called R.U.R. invented the word from “robota”.'),
    L('The @ sign was invented for email addresses.', 'People used @ for hundreds of years before email — in shop prices, like “5 apples @ 10 cents”.'),
  ] },

  /* ── sports ── */
  { id: 'p01', topic: 'Soccer', claims: [
    T('A classic soccer ball has 32 panels.', '12 pentagons and 20 hexagons, stitched into a ball.'),
    T('The World Cup trophy was once stolen and found by a dog named Pickles.', 'In London in 1966, Pickles sniffed it out under a hedge.'),
    L('A soccer game always ends after exactly 90 minutes.', 'The referee adds stoppage time for injuries and delays, so it’s almost always longer.'),
  ] },
  { id: 'p02', topic: 'Sports', claims: [
    T('An Olympic gold medal is mostly silver.', 'It’s silver covered in a thin layer of gold.'),
    T('Someone has played golf on the Moon.', 'Astronaut Alan Shepard hit two golf balls there in 1971.'),
    L('The marathon has been 26.2 miles long ever since ancient Greece.', 'The distance was set at the 1908 London Olympics, to finish in front of the royal box.'),
  ] },

  /* ── codes & language ── */
  { id: 'c01', topic: 'Codes', claims: [
    T('In Morse code, SOS is three short, three long, three short.', '··· ––– ··· — easy to send and hard to mistake.'),
    T('Braille is read with your fingertips.', 'Raised dots in patterns of up to six stand for letters.'),
    L('SOS stands for “Save Our Ship”.', 'It doesn’t stand for anything. It was picked because it’s simple to tap out in Morse.'),
  ] },
  { id: 'c02', topic: 'Words', claims: [
    T('The dot over a lowercase i has a name: a tittle.', 'Really. The j has one too.'),
    T('The word “alphabet” comes from the first two Greek letters.', 'Alpha and beta — the Greek A and B.'),
    L('The longest word in English is “supercalifragilisticexpialidocious”.', 'It’s from a movie song. Longer words exist, like a 45-letter lung disease.'),
  ] },

  /* ── math ── */
  { id: 'm01', topic: 'Math', claims: [
    T('The Romans had no number for zero.', 'Roman numerals have no zero. Zero as a number came from India.'),
    T('Fold a piece of paper in half 42 times and it would be thick enough to reach the Moon.', 'Each fold doubles it: paper about 1/250 of an inch thick × 2⁴² is about 275,000 miles — the Moon is 239,000 miles away. (You can’t really fold it more than about 7 times!)'),
    L('If a coin lands heads 5 times in a row, it’s more likely to land tails next.', 'The coin doesn’t remember. Every flip is still 50–50.'),
  ] },
];
