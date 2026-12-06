# Label rules for item categories

How a person decides the correct category of a receipt item, for the [categorization benchmark](protocol.md). The decision model gets the same definitions (see `categories()` in `.mise/tasks/benchmark.py`), so humans and model are judged against the same rules. The labellers got a German translation with the same content.

## How to label

- Label **what the product is**, not how the receipt spells it. Brand prefixes (M-Budget/MBud, MClass, Bon Chef, Valflora, Condy, Naturaplan, Alnatura) don't decide anything.
- If the name is unreadable or misread, look at the receipt photo. If it's still unclear, choose **unklar**.
- Rows that aren't a product get **kein Artikel**: discounts («Rabatt», «Aktion»), deposits («Depot»), vouchers and Cumulus or Supercard bonuses («Bon»), fees, subtotals and totals. A fee bag («Gebührensack») is a product.
- One category per row. If a product fits two, take the first rule below that matches.
- If Textract paired a name with the amount of a neighbouring row, label the product the **name** names and ignore fragments of other rows. The categorization only ever sees the name; the shift is an extraction error. A name that names no product is **kein Artikel**. (Added in protocol version 3, after labelling, to settle receipt 21.)

## Categories

| Category | Contains | Not here |
|---|---|---|
| Früchte & Gemüse | Fresh fruit and vegetables, salad, fresh herbs, potatoes (also for raclette), mushrooms, cut fruit, dried fruit and vegetables | Frozen or canned vegetables → Tiefkühl & Konserven |
| Milchprodukte & Eier | Milk (also UHT and flavoured milk), cream, butter, yoghurt, quark, cheese (also cream cheese and raclette cheese), eggs | Coffee drinks and plant drinks → Getränke |
| Brot & Backwaren | Bread, rolls, croissants, Zopf, toast bread, tortillas, crispbread, cakes, tarts, pastry and pizza dough, fresh sandwiches | Biscuits and Lebkuchen → Süsswaren & Snacks; frozen pizza → Tiefkühl & Konserven |
| Fleisch & Fisch | Meat, sausages, cold cuts, ham, poultry, fish and seafood (also frozen) | Meat substitutes and tofu → Grundzutaten |
| Teigwaren | Pasta of any shape (Hörnli, Spätzli, Älplermagronen), filled pasta, noodles, also instant noodles | |
| Getränke | Water, soft and energy drinks, juice, syrup, coffee and tea (also beans, capsules and tea bags, herbal tea), coffee drinks, plant drinks, beer, wine, spirits | Milk → Milchprodukte & Eier |
| Süsswaren & Snacks | Chocolate (also cooking chocolate), sweets, chewing gum, biscuits, Lebkuchen, ice cream, desserts in a cup (Vermicelles), crisps, salty snacks, snack nuts | Baking nuts and seeds → Grundzutaten |
| Tiefkühl & Konserven | Frozen food (except meat and fish), frozen pizza, ready meals, soups (also dried soups), tins and jars (tomatoes, beans, pickles, olives, apple sauce) | Sauces → Grundzutaten |
| Grundzutaten | Flour, sugar, salt, spices, oil, vinegar, rice, grains, quinoa, cereals and muesli, oat flakes, baking ingredients, ground and baking nuts, seeds, bouillon, sauces and condiments (also ready sauces in a jar or bag, mayonnaise, ketchup, soy sauce), honey, jam, spreads, tofu | Soups → Tiefkühl & Konserven |
| Haushalt & Reinigung | Cleaning, washing and dishwasher products, regeneration salt, sponges, cloths, rubbish and fee bags, toilet paper, kitchen roll, paper tissues | |
| Haushaltswaren | Durable non-food for the home: candles, batteries, light bulbs, foil, baking paper, freezer bags, napkins, placemats, wrapping paper, storage boxes, moth protection, covers, non-slip mats | |
| Körperpflege & Gesundheit | Shower gel, soap, shampoo, deodorant, toothpaste and floss, razors, skin care, sanitary products, medicine | Paper tissues → Haushalt & Reinigung |
| Sonstiges | A product that fits none of the above (e.g. magazines, flowers, pet food) | Unreadable → unklar |
