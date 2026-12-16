# Apple Home Grid Card

A Lovelace card for Home Assistant that brings devices and rooms together in a customizable grid. It includes views for lights, climate, security, media, cameras, history, automations, and notifications, among others.

> **Make the dashboard your own:** Every Home Assistant user can customize their own dashboard layout. Arrange, resize, hide, or add tiles; create tabs; and choose a theme. Each user's preferences are saved separately, with layouts adapted to desktop, tablet, and mobile screen profiles.

## Install with HACS

1. In Home Assistant, open **HACS → ⋮ → Custom repositories**.
2. Add this repository's GitHub URL and select **Dashboard** as the category.
3. Install **Apple Home Grid Card** from HACS.
4. Reload the Home Assistant frontend.
5. Add the card to a dashboard.

HACS normally registers the resource automatically. If your dashboard manages resources in YAML, add the resource shown by HACS with the type `JavaScript Module`.

## Configure the card

Add a manual card to a dashboard:

```yaml
type: custom:apple-home-grid-card
title: Home
tiles:
  - id: living_room_light
    name: Living Room
    entity: light.living_room
```

`tiles` is required and must be a list. Every tile needs a unique `id`; `name` and `entity` set its label and Home Assistant entity.

Here is an example with optional settings:

```yaml
type: custom:apple-home-grid-card
title: Home
desktop_cols: 8
tablet_cols: 4
mobile_cols: 2
default_theme: dark-glass
tiles:
  - id: living_room_light
    name: Living Room
    entity: light.living_room
    icon: mdi:ceiling-light
    room: Living Room
    size: 2x1
  - id: light_group
    name: All Lights
    entities:
      - light.living_room
      - light.kitchen
```

The card automatically discovers many areas and devices. Users can also customize tiles, tabs, sizes, and layout directly in the card interface. Use `storage_id` to keep multiple card instances separate.

## Features and notes

- Responsive layouts for desktop, tablet, and mobile
- Device and room views with controls for supported Home Assistant entities
- Customizable tabs, tiles, themes, and tile sizes
- Additional widgets such as history graphs, energy flow, to-do lists, and waste collection calendars
- The card UI follows the Home Assistant language and currently supports English and German. English is the default when no supported language is selected.
- Available features depend on your Home Assistant entities, integrations, and user permissions.
- Scheduling features require the optional [Universal Scheduler integration](https://github.com/schblondie/universal_scheduler). The card's other features work without it.

## Translations

The card selects English or German from the Home Assistant language setting and defaults to English if that setting is unavailable or unsupported. Both `translations/en.json` and `translations/de.json` contain the complete set of UI messages. Keep their message keys in sync; the build checks this and embeds both catalogs in the HACS bundle. After editing translations, rebuild:

```sh
python build.py
```

## Development

The source modules are in `src/`. After changing them, rebuild the HACS bundle with Python:

```sh
python build.py
```

The script writes the bundled JavaScript to `dist/apple-home-grid-card.js`. HACS installs this built file; it does not run the build itself.
