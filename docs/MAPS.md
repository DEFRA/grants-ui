# Parcel Map: developer guide

The interactive land parcel selection map is a self-contained browser component backed by a small set of server-side routes. This document describes how it works and how to wire it into a new grant journey.

---

## Overview

The system has three layers:

| Layer                                             | Location                              |
| ------------------------------------------------- | ------------------------------------- |
| **`<parcel-map>` web component**                  | `src/client/javascripts/parcel-map/`  |
| **Server-side routes** (parcels API + tile proxy) | `src/server/common/map/map.plugin.js` |
| **Page controllers**                              | `src/server/common/map/`              |

The component fetches the authenticated user's parcels from `/api/map/parcels`, renders them on a MapLibre GL map, and emits DOM events. The surrounding page decides what to do with those events. The component itself never touches form state.

---

## Running it locally

### Prerequisites: OS Maps API key

The basemap is Ordnance Survey's **OS Maps API** (raster ZXY tiles), which requires an API key. The key is read from config as `maps.land.apiKey` (env var `LAND_MAPS_API_KEY`, marked sensitive) and is only ever used server-side by the `/api/map/os-tiles` proxy. It must never be shipped to the browser.

> This is a separate key from `maps.forms.apiKey`/`maps.forms.apiSecret` (env vars `FORMS_MAPS_API_KEY`/`FORMS_MAPS_API_SECRET`), which the Defra Forms location component uses for its own OS Maps integration. The two are unrelated: this document only covers the `<parcel-map>` component's key.

The basemap always comes from Ordnance Survey. Without a key the basemap 401s and the component shows its error overlay, which looks much like the map being broken.

> **Which OS product?** The key's OS Data Hub project must have the **"OS Maps API"** product added, since a key without it gets `401` from the tile endpoint. We deliberately do **not** use the OS Vector Tile API: it is due to retire in 2028 and is not included in the keys we are issued. (If vector basemaps are ever needed, the successor is the OS NGD API – Tiles.)

#### Generating a key on the OS Data Hub

1. Go to [osdatahub.os.uk](https://osdatahub.os.uk/) and sign up (the free **OS OpenData plan** is enough, as the OS Maps API is included in it).
2. Once logged in, open **API Dashboard → API Projects** and click **Create a new project** (any name, e.g. `grants-ui-local`).
3. In the project, click **Add API** and select **OS Maps API**.
4. Copy the **Project API Key** shown on the project page.

Then add it to `.env`:

```
LAND_MAPS_API_KEY=your-key-here
```

`compose.grants-ui.yml` passes it through to the container.

#### Deployed environments

The key is a secret, so it is **not** set in `cdp-app-config`. It must be configured as a CDP secret per environment. Check it exists before enabling map journeys in a new environment.

### Start the right stack

The parcel geometry always comes from the land-grants API vector tiles, so you need the land-grants stack running:

```
npm run docker:landgrants:up
```

This adds `land-grants-backend` on `:3009` and its seeded Postgres. Both images are pinned to `:latest` with `pull_policy: always` in `compose.land-grants.yml`, so each `up` pulls the newest published image.

> **This catches people out.** Plain `npm run docker:up` points `LAND_GRANTS_API_URL` at `mockserver:1080` and there is **no land-grants API in the base compose file**, so you get a working basemap, no parcels, and nothing obvious in the logs to explain why. Use `docker:landgrants:up`.

### Sign in as a user who actually has parcels

The map routes are all session-authed, so the map cannot load until you have signed in.

1. Open http://localhost:3000/auth/sign-in and pick a pre-seeded user from the Defra ID stub (no real credentials needed).
2. **Use CRN `9000000001`** (Florence Test-Lockwood, Test Alder Carr Farm). The DAL stub only knows its synthetic personas (see `fcp-defra-id-stub/README.md`); this one has ten parcels seeded in the land-grants API, so the map has something to draw.

### Open the map

http://localhost:3000/example-grant-with-map/start, then continue to `/select-land-parcel`.

### What working looks like

- The OS basemap draws (roads, field boundaries), not a blank grey pane.
- Parcel polygons render on top in the GOV.UK palette, each labelled with its `SHEET-PARCEL` ID.
- **Styles** and **Key** buttons sit in the top-right of the map. Picking another basemap in Styles keeps the parcels and their highlights.
- Clicking a parcel selects it, highlights it, and shows a tooltip with the parcel's total area.
- <kbd>Tab</kbd> into the map opens the keyboard listbox of parcels; <kbd>Enter</kbd> selects at the crosshair.
- **Continue** is clickable regardless of selection; submitting with nothing selected re-renders the page with an inline error (see `MapSelectPageController` below). On a successful submission the next page receives `?parcelId=`.
- Network tab: `/api/map/parcels` returns `200`, `/api/map/os-tiles/{z}/{x}/{y}` returns `200` (`image/png`), and `/api/map/parcel-tiles/{z}/{x}/{y}` returns `200` (`application/x-protobuf`).

### Parcel badges

The existing MapLibre GeoJSON clustering groups nearby parcel label points below zoom 11. At overview zoom, unclustered points also show a `1` badge. Badge radii are 14px for 1–4 parcels, 20px for 5–19, and 26px for 20 or more. At zoom 11, badges give way to individual parcel boundaries and references.

The initial view fits the holding at overview zoom. Once MapLibre has clustered the complete holding, a single group opens at parcel detail instead. The existing bulk locate request supplies each parcel's full bounds, and badges use one stable point per parcel at its bounds centre. Badge clicks fit those bounds and cross the detail threshold. On an enlarged map (see [map size](#map-size)), a group too wide for parcel detail is fitted as smaller badges instead. Polygon tiles only draw boundaries: parcels omitted at low tile zooms still contribute to badge counts. This requires the land-grants API locate response to include `parcels: [{ id, bounds }]`; no extra location requests or grant configuration are needed.

### When it doesn't work

| Symptom                                             | Most likely cause                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| "There was a problem loading the map."              | Missing or wrong `LAND_MAPS_API_KEY`, or the key's OS project lacks the OS Maps API product (`401` on `/api/map/os-tiles`). |
| Basemap draws, but no parcels and no error          | Signed in as a persona whose parcels are not seeded in the land-grants API; use `9000000001`.                               |
| Basemap draws, parcels missing                      | Running `docker:up` rather than `docker:landgrants:up`, so there is no land-grants API to serve parcel geometry.            |
| Changes to `webpack.config.js` appear to do nothing | It isn't volume-mounted. Run `npm run docker:rebuild && npm run docker:up`.                                                 |

---

## Adding the map to a new journey

### 1. Register `mapPlugin`

The plugin must be registered once. Check it is already present in your server plugin list, as it is shared across all journeys that use the map.

```js
// src/server/router.js (or wherever plugins are registered)
import { mapPlugin } from '~/src/server/common/map/map.plugin.js'

await server.register(mapPlugin)
```

### 2. Register the controller

`MapSelectPageController` must be importable by the form engine. Add them to the controller registry if they are not already there.

```js
import MapSelectPageController from '~/src/server/common/map/map-select-page.controller.js'
```

### 3. Define the pages in your YAML

Minimum viable journey, single parcel selection, straight to check-your-answers:

```yaml
pages:
  - title: Select a land parcel
    id: <uuid>
    path: /select-land-parcel
    controller: MapSelectPageController
    components:
      # HiddenField gives the engine a state slot for the parcel ID.
      # shortDescription appears on the summary page.
      - name: selectedParcelsDisplay
        id: <uuid>
        type: HiddenField
        title: Land parcel
        shortDescription: Land parcel
        options:
          required: false

  - title: Check your answers
    id: <uuid>
    path: /submit-your-application
    controller: MapSubmissionPageController

  - title: Confirmation
    id: <uuid>
    path: /confirmation
    controller: ConfirmationPageController
```

#### Multi-select

To allow selecting multiple parcels, set `multiSelect: true` in the page's `config` block:

```yaml
pages:
  - title: Select land parcels
    path: /select-land-parcel
    controller: MapSelectPageController
    config:
      multiSelect: true
```

#### Page `config` flags

| Flag                      | Type             | Default | Effect                                                                                              |
| ------------------------- | ---------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `multiSelect`             | `boolean`        | `false` | Allow selecting more than one parcel.                                                               |
| `showParcelDetails`       | `boolean`        | `true`  | Show expandable action and consent details when one parcel is selected in the text list.            |
| `requireAvailableActions` | `boolean`        | `true`  | Require an eligible action for each selected parcel when the grant configures `enabledLandActions`. |
| `parcelPageSize`          | Positive integer | `20`    | Parcels per text-list page. Missing and invalid values fall back to 20.                             |

With `multiSelect`, the text list renders checkboxes. On the map, clicking an unadded parcel opens its details card and highlights it yellow. **Add parcel** adds it to the selection and turns it blue. Opening an added parcel offers **Remove parcel**. Closing the card leaves the selection as it was.

Both views share a selection summary with the parcel references, selected count and total area in hectares. Users can remove individual parcels or use **Clear all**. The map highlights and list checkboxes stay in sync when switching views. With JavaScript disabled, users can submit the text list directly.

`showParcelDetails` applies independently of selection mode. Example Grant with Map sets it to `false` on its multi-select page to demonstrate the compact list.

### What the page controllers do

#### `MapSelectPageController`

Extends `QuestionPageController` (wrapped in `withTaskContext`). Renders `map-select-parcel.html`.

**GET** loads the user's parcels with `fetchParcels` and passes the parcel list, total area and page settings to the view. It restores the saved selection when a user revisits a multi-select page. A failed lookup renders an error summary and logs the upstream detail. If the account has no parcels, the page shows an error and disables Continue.

**Continue (POST)** reads the submitted `landParcels` IDs. The JavaScript multi-select flow submits the full selection through hidden inputs in either view. The text-list fallback submits native form controls. The controller requires at least one parcel and, in multi-select mode, checks that every submitted ID is available to the signed-in business. When the grant configures `enabledLandActions` and the page requires available actions, it checks that each selected parcel has an eligible action. If any parcel has none, it re-renders the page with an error and preserves the previously saved selection. On success:

- Saves `selectedParcelIds` and `selectedParcelsDisplay` through Grants UI Backend. Multi-select also saves a copy keyed by page path for restoration on return.
- In single-select mode, appends `?parcelId=<id>` to the redirect URL so downstream controllers (e.g. `SelectLandActionsPageController`) receive the parcel ID via query string.

The server renders the full text list once. When the list exceeds `parcelPageSize`, JavaScript uses the GOV.UK pagination controls to show one page of parcels at a time and updates `parcelPage` in the URL. Page turns keep selections in the same form without a request. A bookmark restores the page number. Unsaved choices are held in the open form. The full list remains usable when JavaScript is disabled or the page module fails to load. Continue submits the complete selection and keeps the active view if validation fails.

##### Session state written by `MapSelectPageController`

| Key                          | Type                       | Description                                                  |
| ---------------------------- | -------------------------- | ------------------------------------------------------------ |
| `selectedParcelId`           | `string`                   | First (or only) selected parcel ID (single-select mode only) |
| `selectedParcelIds`          | `string[]`                 | All selected parcel IDs                                      |
| `selectedParcelsDisplay`     | `string`                   | Comma-separated IDs, used by the summary page                |
| `multiSelectParcelIdsByPage` | `Record<string, string[]>` | Saved multi-select IDs keyed by page path                    |

#### `MapSubmissionPageController`

Extends `SummaryPageController` (wrapped in `withTaskContext`). This is the check-your-answers page for a map journey. It reads no map-specific payload; its only override is **POST**, which redirects to the journey's confirmation path (`getConfirmationPath`). Use it as the `controller` for the summary page in the YAML above.

### Example journey YAML

A complete working example is [`example-grant-with-map.yaml`](../compose/config-broker/example-grants/example-grant-with-map/grants-ui/example-grant-with-map.yaml) in this repo (served from `grants-ui-backend` at runtime). It demonstrates:

- Single parcel selection with `MapSelectPageController`
- Actions selection with `SelectLandActionsPageController` (receives `?parcelId=` from the redirect)
- Multi-select after the land and actions step
- Check-your-answers with `MapSubmissionPageController`
- Confirmation page

---

## The `<parcel-map>` web component

### Attributes

| Attribute       | Values               | Default   | Description                                                                                    |
| --------------- | -------------------- | --------- | ---------------------------------------------------------------------------------------------- |
| `multi-select`  | `"true"` / `"false"` | `"false"` | Allow selecting more than one parcel at a time                                                 |
| `defer-loading` | boolean attribute    | absent    | Do not initialise the map until the attribute is removed (used while the list view is showing) |

**Single-select:** clicking a parcel selects it and replaces any previous selection. Clicking the same parcel keeps it selected.

**Multi-select page:** a map interaction opens the parcel card. The page clears the map plugin's temporary selection and draws the inspected and added highlights separately from that selection.

`multi-select` is read once when the component connects. Changing it afterwards has no effect (re-create the element to reconfigure).

### Methods

| Method                    | Description                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `selectParcels(ids)`      | Select the given parcel IDs once the map is ready                                                            |
| `clearSelection()`        | Deselect every parcel                                                                                        |
| `highlightSelection(ids)` | Draw the blue overlay for parcels added by the page. Pass an empty array to clear it.                        |
| `highlightInspection(id)` | Draw the yellow overlay for the unadded parcel in the open card. Omit the ID to clear it.                    |
| `focusParcels()`          | Re-fit the viewport to every selectable parcel                                                               |
| `resize()`                | Resize the map to its container and re-fit the parcels; call after showing a map that was initialised hidden |
| `getLastEvent(type)`      | The last `parcel-map:ready`/`parcel-map:error` event, for listeners attached after it fired                  |

### Height

Set height via CSS directly on the element. The component fills 100% of whatever dimensions it is given:

```html
<parcel-map style="display:block;width:100%;height:500px;position:relative"></parcel-map>
```

If no height is set via CSS the component falls back to `MAP_DEFAULT_HEIGHT` (defined in `config.js`).

### Dispatched events

All events bubble.

| Event                  | `detail`                                    | When                                                       |
| ---------------------- | ------------------------------------------- | ---------------------------------------------------------- |
| `parcel-map:ready`     | _(none)_                                    | Map initialised and parcels loaded successfully            |
| `parcel-map:error`     | `{ reason: 'unavailable' \| 'no-parcels' }` | Map or parcels API failed; `reason` describes the cause    |
| `parcel-map:selection` | `{ selectedIds: string[] }`                 | User clicks a parcel (empty array when all are deselected) |

`reason` values for `parcel-map:error`:

- `'unavailable'`: map initialisation failed or the parcels API returned an error
- `'no-parcels'`: API returned successfully but the user has no parcels

The page wiring in `parcel-select-page.js` is the canonical example of how to consume these events.

### Accessible selection (interact plugin)

Selection is handled by the `@defra/interactive-map` **interact plugin**, not raw MapLibre click handlers. This gives every input method a route to select a parcel:

- **Pointer:** click a parcel
- **Touch:** a crosshair with a "Select" action button
- **Keyboard:** <kbd>Enter</kbd> selects at the crosshair target; <kbd>Tab</kbd> opens a listbox of parcels navigable with arrow keys

The plugin only selects a polygon on an exact geometric hit, which is impractical for small zoomed-out parcels. The component adds a rendered-pixel fallback (see `withParcelMapProvider` in `helpers.js`) so parcels stay selectable at any zoom, by pointer and by keyboard.

The component listens to the plugin's selection events and re-dispatches them as `parcel-map:selection`, so page-level consumers are unaffected by the plugin internals.

### Moving the map (keyboard)

Panning and zooming are separate from selection: they come from MapLibre's built-in keyboard handler, which we leave enabled (the `@defra/interactive-map` maplibre provider constructs the map without `keyboard: false`). **Tab to the map so its canvas has focus**, then:

- **Arrow keys:** pan
- <kbd>+</kbd> / <kbd>=</kbd> to zoom in, <kbd>-</kbd> to zoom out

Rotation is deliberately disabled (`dragRotate: false` plus `disableRotation()` in the provider), so there is no keyboard rotate.

Note that the **arrow keys are context-dependent**: with the map canvas focused they pan the map, but once <kbd>Tab</kbd> has moved focus into the interact plugin's parcel listbox they move between parcels instead. Zoom-out is capped at `MAP_MIN_ZOOM` (7); see [Loading and error behaviour](#loading-and-error-behaviour).

The plugin needs a single property that uniquely identifies each parcel feature. The land-grants API tiles don't provide one directly, so the grants-ui tile proxy adds it. See `withCompoundParcelIds` in `mvt-compound-id.js` for why and how.

### Loading and error behaviour

- While initialising, the component shows a grey "Loading map…" skeleton (`role="status"`).
- The parcels fetch is retried once (after 1 s) on failure; the map load itself has a 10 s timeout. The relevant constants (`FETCH_MAX_ATTEMPTS`, `FETCH_RETRY_DELAY_MS`, `MAP_LOAD_TIMEOUT_MS`) live in `config.js`.
- On an `'unavailable'` error the component replaces the map with an inline "There was a problem loading the map." overlay (`role="alert"`).
- On a `'no-parcels'` error it renders nothing. Messaging is left to the page: `MapSelectPageController` already renders the GOV.UK error summary and a disabled Continue button server-side.
- On `map-select-parcel.html`, any map error switches the page to the text list in-page (without changing the saved view preference), so the form stays usable.
- The viewport is fitted to the parcels' bounding box on load; the map does not persist its viewport in the URL (`urlPosition: 'none'`).
- Zoom-out is capped at `MAP_MIN_ZOOM` (7), because the OS raster basemap has no tiles below z7, so without the cap users could zoom out into a blank void.

### Asset loading

Webpack builds two JS bundles (entries in `webpack.config.js`): `parcel-map.js` (the component) and `parcel-select-page.js` (the page wiring — see [Dispatched events](#dispatched-events)). The template loads them as ES modules in `{% block bodyEnd %}`:

```html
<script type="module" nonce="{{ cspNonce }}" src="{{ getAssetPath('parcel-map.js') }}"></script>
<script type="module" nonce="{{ cspNonce }}" src="{{ getAssetPath('parcel-select-page.js') }}"></script>
```

In production webpack outputs a content-hashed filename (`parcel-map.[contenthash:7].min.js`). `getAssetPath` resolves the correct path via `assets-manifest.json`, so the reference stays valid across deployments.

The `@defra/interactive-map` CSS must also be loaded. It is copied by webpack's CopyPlugin and served via an explicit route in `serve-static-files.js`. The template loads it in `{% block head %}`:

```html
<link rel="stylesheet" href="{{ getAssetPath('stylesheets/interactive-map.css') }}" />
```

> **Note for Docker:** `webpack.config.js` is not volume-mounted. After changing it, run `npm run docker:rebuild && npm run docker:up` to rebuild the image.

### Basemap provider

The basemap is Ordnance Survey's raster basemap, served through the server-side proxy described below. It is authoritative UK survey data, including the farmland/parcel boundary detail the journey depends on.

### Map controls: Styles and Key

Two labelled buttons sit in the top-right of the map:

- **Styles** opens the `@defra/interactive-map` **map-styles plugin** (`map-styles.js`). It offers the **Outdoor**, **Dark** and **Black/White** basemaps and the **Small**, **Medium** and **Large** map sizes. On a narrow map, which includes the two-thirds page column, it opens as a drawer along the bottom of the map. The vendor saves the user's choice in localStorage, keyed by the map container's stable id (`parcel-map-canvas`). All three styles come from the same OS Outdoor raster tiles; see [`GET /api/map/os-basemap`](#get-apimapos-basemap). The thumbnails in `src/client/assets/images/map-styles` are the vendor's OS Outdoor raster thumbnail with each style's raster paint applied.
- **Key** opens a legend panel (`map-key.js`) drawn from the same `PARCEL_STYLE_*` definitions in `config.js` that `selection.js` paints the parcels with, so changing one updates both the map and its key. On a multi-select map it lists Available, Selected, Added to application and Group of land parcels. On a single-select map, where each parcel has its own colour, it lists only the selection outline and groups.

Switching style replaces the whole MapLibre style, which removes the parcel sources and layers. The component re-adds them on `map:stylechange`, then refills the labels and re-applies the current selection paint. The interact plugin restores its own selection outline.

#### Map size

The vendor enlarges the map by rendering it into a smaller box and stretching that with a CSS transform: 1.5 times for Medium and 2 times for Large. MapLibre's pixels are then smaller than the page's. Code that mixes the two, such as placing an element over the map or measuring one to work out padding, must convert with `getMapScale()` (`map-scale.js`).

An enlarged map also shows less ground at the same zoom. The component therefore groups parcels over a smaller area, and re-fits all parcels after a size change unless the user has moved the map.

The vendor only reads the screen's pixel density at load and on a size change. `pixel-ratio.js` updates it when the density changes, so the map stays sharp after a browser zoom or a move to another monitor.

#### Buttons and the page form

The map sits inside the page's form, and some vendor buttons have no `type`, which would make them submit buttons. The component gives those `type="button"`, so that they do not submit the page and pressing Enter in the parcel list activates **Continue**. The search box is a form of its own and keeps its submit button.

---

## Server-side routes (`map.plugin.js`)

### `GET /api/map/parcels`

Fetches the authenticated user's parcels from the DAL, enriches them with area data from the land-grants API, and returns:

```json
{
  "features": [
    {
      "type": "Feature",
      "id": "SD7148-9160",
      "properties": { "id": "SD7148-9160", "sheet_id": "SD7148", "parcel_id": "9160", "areaHa": 2.5, "bounds": { "minLng": -2.5, "minLat": 51.4, "maxLng": -2.4, "maxLat": 51.5 } }
    }
  ],
  "bbox": { "minLng": -2.5, "minLat": 51.4, "maxLng": -2.3, "maxLat": 51.6 }
}
```

The features carry properties, including per-parcel `bounds`, but no polygon geometry: the component uses `PARCEL_TILES_URL` (a client-side constant in `config.js`) as the vector tile source and streams geometry from `/api/map/parcel-tiles/{z}/{x}/{y}`. Returns `503` if the land-grants API is unavailable.

`ENABLE_LAND_GRANT_MAP_ACTION_COUNT` controls whether the map fetches action counts on load for its tooltips. It defaults to `false`; selecting a parcel still loads its count for the details panel.

The parcel list uses only basic parcel references and areas on entry, regardless of that setting. Action counts and SSSI/HEFER requirements are fetched through the single-parcel consents endpoint only when exactly one parcel is selected. At most one request runs at a time: changing the selection aborts a request for a different parcel and fetches the new one straight away, and a request that takes longer than `PARCEL_DETAILS_REQUEST_TIMEOUT_MS` (10 s) is aborted and reported as a failure. Successful responses are cached for the page, so switching views in-page does not refetch. The map starts when the user chooses the map view, so a saved list preference does not trigger map requests or bulk action calculations. Switching views saves the browser preference in localStorage and follows a GET link back to the same page. A one-use, journey-URL-scoped sessionStorage value carries the current selection (every selected parcel, in multi-select) across that navigation; selected-parcel details are fetched again in the new document. If browser storage is blocked, the views switch in-page instead. Without JavaScript, the list remains selectable and Continue opens the selected parcel's actions and requirements on the next page.

### `GET /api/map/parcel-tiles/{z}/{x}/{y}`

Proxies MapLibre vector tile requests to the land-grants API. Fetches the current user's parcel IDs from `fetchParcels` (concurrent tile requests share one in-flight lookup per SBI) and sends them in the POST body so they are never exposed in the tile URL. Each tile is re-encoded on the way through (`withCompoundParcelIds`) to stamp the compound `id` property onto every feature; see the interact plugin section above. Returns the protobuf tile buffer with `Cache-Control: no-store`: the URL is only `{z}/{x}/{y}` with no per-user scoping, so any positive max-age would let the browser replay one user's parcel geometry to whoever is signed in next at the same tile coordinate after a logout/login.

### `GET /api/map/os-basemap`

Serves a locally built MapLibre style for the OS Maps **raster** basemap. No upstream call is involved. The style contains one raster source pointing at the `/api/map/os-tiles` proxy (layer fixed server-side by `OS_MAPS_LAYER`, zooms 7–20) and one raster layer. An optional `style` query (`outdoor`, the default, `dark` or `black-white`; anything else is a `400`) selects the Styles panel's basemap. The OpenData plan has no dark or greyscale raster layer, so `dark` and `black-white` recolour the same Outdoor tiles with raster paint properties: greyscale with the brightness range reversed, and greyscale only. Every style therefore shares one tile proxy and cache. No `glyphs` URL is set: parcel-label text is generated locally in the browser by MapLibre (TinySDF), so no font files are hosted or fetched. Absolute URLs are built from the configured `APP_BASE_URL` (falling back to the request origin for bare local dev). Served with `Cache-Control: private, max-age=3600`.

### `GET /api/map/os-tiles/{z}/{x}/{y}`

Uses the existing `@hapi/h2o2` proxy plugin to stream OS Maps raster tiles from the configured `maps.land.baseUrl`, injecting the API key server-side so the browser never sees it. Session authentication, coordinate validation and the fixed `Outdoor_3857` layer remain enforced. Browser headers and query parameters are not forwarded. Successful tiles use the upstream content type and length, with `Cache-Control: public, max-age=3600` (configurable), because basemap tiles are identical for every user.

Non-success upstream statuses (e.g. `401` from a key without the right product) are logged and passed through with an empty body. Redirects are not followed or exposed to the browser, to avoid exposing a key-bearing `Location`. Network failures and request timeouts return `503`; bodyless `204`/`205` responses return `502`. Error logs omit the key-bearing query string, upstream body and raw Wreck error, which can contain the secret URL.

---

## Configuration

| Config key                         | Env var                              | Default                                | Purpose                                                                                                             |
| ---------------------------------- | ------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `maps.land.apiKey`                 | `LAND_MAPS_API_KEY`                  | _(none)_                               | OS Data Hub key. Sensitive, server-side only. See [Prerequisites: OS Maps API key](#prerequisites-os-maps-api-key). |
| `maps.land.baseUrl`                | `LAND_MAPS_BASE_URL`                 | `https://api.os.uk/maps/raster/v1/zxy` | Upstream the `/api/map/os-tiles` proxy calls. Override to point at a stub or an egress proxy.                       |
| `maps.land.tileCacheMaxAgeSeconds` | `MAP_TILE_CACHE_MAX_AGE_SECONDS`     | `3600`                                 | `Cache-Control` max-age on tiles and the basemap style. Lower it to chase a stale-tile problem.                     |
| `landGrants.enableMapActionCount`  | `ENABLE_LAND_GRANT_MAP_ACTION_COUNT` | `false` (`true` in local Compose)      | Fetch and display action counts on map load. Disable to avoid bulk action calculations.                             |

Deliberately **not** configurable, and worth knowing why:

- **The OS basemap layer** (`Outdoor_3857`) is pinned in `os-maps.js`. Pinning it server-side is what stops a browser asking the proxy for a layer our key isn't scoped for, i.e. it's what keeps the key from being spent on arbitrary OS products.
- **The OS zoom range** (7–20) is likewise pinned. These are facts about what OS publishes, not deployment choices, and they are the validation bound on a proxy that spends a metered API key. An env var could widen that bound with no code review on the path.
