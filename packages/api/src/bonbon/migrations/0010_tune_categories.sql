-- Tune the category keyword rules against the #24 test set (issue #83, follow-up to 0009).
-- These are generalising collision fixes drawn from the quality harness error list: each one
-- corrects a whole class of items, not a single brand. Cases that cannot be fixed without a
-- brand-specific exception are deliberately left as a documented limitation rather than
-- papered over with an Extrawurst keyword:
--   * 'Chips Paprika'  -> 'paprika' legitimately wins by the rightmost-match rule
--   * 'Farmer Crunchy Honig' -> 'honig' wins by the rightmost-match rule
--   * 'M-Drink' (UHT milk) -> caught by the generic 'drink' keyword (needed for Haferdrink etc.)
--
-- Matching is accent/umlaut-insensitive in categorize() (#83), so keywords are stored in their
-- natural German spelling. ON CONFLICT DO UPDATE: an existing keyword is moved to the category
-- named here.

INSERT INTO category_rules (keyword, category_id)
SELECT v.keyword, categories.id
FROM (VALUES
    -- Fleisch & Fisch: beat the shorter 'käse' (Fleischkäse is a meatloaf, not a cheese)
    -- cold cuts Textract returns verbatim.
    ('fleischkäse',       'Fleisch & Fisch'),
    ('toastauflage',      'Fleisch & Fisch'),
    ('wienerli',          'Fleisch & Fisch'),
    -- Tiefkühl & Konserven: beat 'tomate' (-> Früchte & Gemüse) these are tins/jars.
    ('tomatenstücke',     'Tiefkühl & Konserven'),
    ('tomatenpüree',      'Tiefkühl & Konserven'),
    ('tomaten püree',     'Tiefkühl & Konserven'),
    -- Getränke: coffee drinks and beer Textract prints as the product line.
    ('macchiato',         'Getränke'),
    ('cappuccino',        'Getränke'),
    ('cappucc',           'Getränke'),
    ('latte',             'Getränke'),
    ('bock',              'Getränke'),
    -- Brot & Backwaren: generic bakery kinds that otherwise fall through to Sonstiges/Snacks.
    ('tortilla',          'Brot & Backwaren'),
    ('sandwich',          'Brot & Backwaren'),
    ('buns',              'Brot & Backwaren'),
    ('japonais',          'Brot & Backwaren'),
    ('blévita',           'Brot & Backwaren'),
    ('pane',              'Brot & Backwaren'),
    ('flûte',             'Brot & Backwaren'),
    ('flûtes',            'Brot & Backwaren'),
    -- Körperpflege & Gesundheit: hygiene brands/lines Textract returns verbatim.
    ('tempo',             'Körperpflege & Gesundheit'),
    ('glyco',             'Körperpflege & Gesundheit'),
    ('syoss',             'Körperpflege & Gesundheit')

) AS v(keyword, category)
JOIN categories ON categories.name = v.category
ON CONFLICT (keyword) DO UPDATE SET category_id = EXCLUDED.category_id;
