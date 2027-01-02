// What makers say about products whose own manual isn't online. It wins over what a search finds for a similar model.
const PRODUCTS = [{
  item: /\b(tcl|sweeva)\b.*\b2[, .]?000 ?m\b/i,
  goal: /\b(water|tank|fill|refill|mop\w*|wet)\b/i,
  notes: `TCL's page for the Sweeva 2000M says it vacuums and mops at the same time, with a 130 ml water tank and a 400 ml dust bin. It is not the plain Sweeva 2000, which only vacuums.
On the 2000M, the dust box and water tank are one piece that slides out of the back edge of the robot like a drawer, with a big release button on it. It doesn't come out of the top.
The manual of its sister models, the Sweeva 3000M and 3500M, fills the tank like this: turn the robot off and take out the two-in-one dust box and water tank. Take the dust box off the water tank. Open the rubber plug on the tank and pour clean water into the hole under it. Close the plug and wipe off any spilled water. Put the two pieces back together and push them into the robot until they are fully in place. The mop cloth goes on the mop holder under the robot. Take the mop holder off while it charges, and don't mop carpets.
Four or five steps are enough: off and out, dust box off, plug and water, back together and in. None of them is dangerous.`,
  sources: [
    { url: 'https://www.tcl.com/global/en/sweeva/sweeva-2000m', title: 'TCL Sweeva 2000M' },
    { url: 'https://fccid.io/m/f674b4045bcdd0aa215053c2b4d430fadc3df5088b2d1d3a3d66a10d34b3f493.pdf', title: 'TCL Sweeva 3000M and 3500M manual' },
  ],
}];

export const known = ({ item, problem }) => PRODUCTS.find((p) => p.item.test(item) && p.goal.test(problem));
