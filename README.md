# worldtemp

An interactive 3D globe of average monthly temperature. Scrub through the year and watch the
seasons move across the planet.

![The globe in mid-January, turned to Asia: Siberia deep purple, the tropics pale yellow. A pin on Tokyo, and in the timeline below its year as a curve over the month slider, from 5.3 °C in January to 28.0 °C in August, with a band for the shortest and the longest day](docs/screenshot.webp)

Click or tap a place to pin it. The timeline grows a curve of that place's year on the scrubber's
own axis, and **Same temperature** lights up everywhere on Earth that is like it on that date.

Everything is served from disk. Once the page has loaded there are no network requests at all.

```bash
npm install
npm run data     # one-off: downloads sources and bakes 12 PNGs (~3.2 GB down, a few minutes)
npm run dev
npm test         # the sun, the calendar, links, place names, and readings against the raw PNGs
```

`npm run data` only needs running once — its output is committed, so a fresh clone can go straight
to `npm run dev`. Re-run it only to change resolution, the encoded range, or the years averaged
(`CLIM_FROM`/`CLIM_TO` in `scripts/build-data.ts`). Downloads are cached in `data/raw/`, so a re-run
fetches nothing it already has.

## Controls

| | |
|---|---|
| drag | rotate |
| scroll / pinch / `+` and `−` keys or buttons | zoom |
| crosshair button | reset the globe to the opening view |
| hover | read the temperature, and the sunrise/sunset, under the cursor |
| click / tap | pin a place: its year, its light and a link to it |
| `s` | light up everywhere with the pinned place's temperature, or its hours of daylight |
| `Esc` | unpin |
| `tab` to the globe, then arrows and `enter` | turn it, and pin the place in the ring |
| slider / `←` `→` | scrub the year (hold `shift` for whole months) |
| month name / chevrons | jump to the middle of a month / step one month |
| `space` | play / pause |
| speed slider / `[` `]` | playback rate, 0.25× to 4× |
| `r` | toggle the colour scale between relative and absolute |
| `l` | toggle country labels |
| `b` | toggle country borders |
| `o` | toggle ocean colouring (off shows the flat sea tone last picked) |
| `d` | switch between temperature and daylight |
| focus button / `Esc` | hide the controls / return to the atlas |

Switch between **Temperature** (the monthly climatology) and **Daylight** (hours between sunrise
and sunset) at the top. The legend on the left shows the units and whether the scale is relative
or absolute. On narrow screens it runs horizontally above the timeline instead. The controls fade
when idle; move towards a control, tap the globe or use the keyboard to bring them back. Focus mode
keeps them hidden until you use the top-right button or `Esc`. Hover readings work in both modes.

**Settings** holds the scale, palette, ocean style (colour-mapped, blue, grey or glass), map layers,
playback speed and star count. The About section at the bottom names every data source.

Playback speed uses a log scale — one
full year in twelve seconds at 1×, four times that at each end — so half speed and double speed sit
the same distance either side of centre, with a detent on 1× because otherwise landing exactly on it
is luck. A year that takes 48 seconds is long enough to watch the monsoon arrive; one that takes
three is the whole planet breathing.

Seven palettes. Two are diverging, and only they claim their midpoint means something: **thermal**
welds white to 0 °C, **spectral** does the same with a pale straw but spends the difference on
green, cyan and amber. **Turbo** is the one to reach for when the question is "how many values can I
tell apart" — a full-spectrum ramp whose lightness, unlike `jet`, climbs monotonically, so it never
invents an edge where the data is smooth. **Magma**, **plasma** and **viridis** are the perceptually
uniform sequential set, and **mono** has no hue at all, which is the quickest way to tell a real
pattern from an artefact of the palette. Camera, month and every setting are kept in
`localStorage`, so a reload puts you back where you were. While a place is pinned the address holds
it too, with the date, the mode and the view, so copying the address copies the picture:
`#place=59.33,18.07&date=12-28&view=45.00,15.00,1.00`, latitude first.

Without WebGL 2 there is a flat map of the same data instead of the globe, with the date slider and
the readings. With `prefers-reduced-motion` the opening move, the glides and the twinkle are off.

It opens centred on Europe, at today's date. Because a monthly mean describes the middle of its
month, "today" is a position *between* two samples — 30 August sits about half way from the August
field toward the September one, and the readout says so.

## Data

| Layer | Source | Grid | Period | Quantity |
|---|---|---|---|---|
| Land | [WorldClim 2.1 / CRU-TS 4.09](https://www.worldclim.org/data/monthlywth.html) 10′, averaged here | 2160 × 1080 | 2015–2024 | 2 m air temperature |
| Antarctica | [WorldClim 2.1](https://www.worldclim.org/data/worldclim21.html) `tavg` 10′ | 2160 × 1080 | 1970–2000 | 2 m air temperature |
| Ocean | [NOAA OISST v2.1](https://psl.noaa.gov/data/gridded/data.noaa.oisst.v2.highres.html) monthly means, averaged here | 1440 × 720 | 2015–2024 | sea surface temperature |
| Relief | [Natural Earth shaded relief](https://www.naturalearthdata.com/downloads/10m-shaded-relief/10m-shaded-relief-basic/) 1:10m, from SRTM Plus | 5400 × 2700 | — | hillshade |
| Coastline | [Natural Earth land](https://github.com/topojson/world-atlas) 1:10m, rasterised here | 5400 × 2700 | — | land coverage |

The two terrain rasters are written as separate single-channel PNGs rather than one interleaved
image, which is worth about 40% of the size. PNG predicts each byte from its
neighbour along the row, and a hillshade's fine texture is the hardest thing here to predict, so
putting three unrelated bytes between every pair the filter could have used costs real space.

Writing them costs one non-obvious line. pngjs always allocates four bytes per pixel whatever colour
type its constructor is handed, so a buffer filled one byte per pixel is read four at a time unless
the *write* options say `inputColorType: 0`. Getting that wrong produces a file of the right
dimensions, the right colour type and a thoroughly plausible size, containing almost entirely 255 —
which reads as "all land", so the coastline vanishes, the hillshade flattens and the ocean toggle
stops doing anything, in silence. The build now reads both rasters back and checks that the Atlantic
and Pacific are water, the Sahara is land and open ocean is flat, because file size is not content.

| Borders | Natural Earth 110 m via [world-atlas](https://github.com/topojson/world-atlas) | — | — | public domain |

> Fick, S.E. and R.J. Hijmans, 2017. *WorldClim 2: new 1km spatial resolution climate surfaces for
> global land areas.* International Journal of Climatology 37 (12): 4302–4315.
>
>
> Huang, B., C. Liu, V. Banzon, E. Freeman, G. Graham, B. Hankins, T. Smith and H.-M. Zhang, 2021.
> *Improvements of the Daily Optimum Interpolation Sea Surface Temperature (DOISST) Version 2.1.*
> Journal of Climate 34 (8): 2923–2939.
>
> OISST data provided by NOAA PSL, Boulder, Colorado, USA, from https://psl.noaa.gov

**The globe blends two different measurements.** Weather-station climatology only exists over land;
the oceans are sea surface temperature from a different instrument. This is what makes the whole
sphere legible instead of half-grey, but it means a coastline is a genuine discontinuity in *what is
being measured*, not just in value. The hover readout always says which of the two you are looking
at. The two masks very nearly tile the globe — 34.64% land, 64.87% ocean — and the 0.5% in neither
is water, mostly Antarctic ice shelf, filled as described under *The ice shelves* below.

**Land and ocean are on the same ten years, and they are the latest ten.** Neither half of the
globe is downloaded as a climatology. WorldClim publishes a monthly *series* — CRU-TS 4.09
downscaled and bias-corrected against WorldClim 2.1, 1950 to 2024 — and NOAA publishes OISST v2.1 as
monthly means from 1981 to last month, so `npm run data` averages both over the same window itself.
The spatial detail on land still comes from WorldClim 2.1; what CRU supplies is the shift onto
recent years.

The window is 2015–2024, the most recent ten years the land series reaches, rather than the WMO's
1991–2020 normal. A 30-year normal is centred fifteen years before it ends, and in a warming climate
that is not a rounding error: 1991–2020 is centred on 2005, and the previous move of the same
twenty years, from 1970–2000, shifted the land by +0.61 °C. A decade centred on 2020 is the present
within a few years. What it gives up is averaging: ten years leave more weather in the mean than
thirty, so a single strong El Niño, or one very warm Siberian winter, carries three times the
weight. That is a deliberate trade, and two constants in `scripts/build-data.ts` undo it.

The ocean also moved product, not just period. The 1° OISST v2 the globe used to draw stopped in
2020 when its inputs were discontinued; v2.1, its replacement, is the 0.25° daily analysis, whose
monthly means come as one 2.2 GB file read with [h5wasm](https://github.com/usnistgov/h5wasm). The
sea grid is four times finer on each axis for it.

**Except Antarctica, which CRU-TS does not cover.** 97% of the pixels the series is missing are south
of 60° S, and the gap cannot simply be left: the dilation pass below would fill the coldest place on
Earth from its ocean neighbours at about −1.8 °C, and `T_MIN = −70` exists precisely because of the
Antarctic plateau. So those pixels keep the 1970–2000 field, and the about section names it as its own
tier rather than quietly averaging two periods under one label. The remaining 3% is a scatter of
islands too small for CRU's 0.5° grid to resolve.

**The ice shelves are in neither layer.** Floating ice is not land to WorldClim, and not open sea to
OISST v2.1's quarter-degree mask, so Filchner–Ronne, Amery and the rest — about eleven thousand
pixels — have no value at all. The old 1° grid was too coarse to leave them out, and drew them as
sea at the −1.8 °C of water under ice. The build reproduces that by growing the sea in over the gap,
pass by pass, from sea neighbours only: averaging in the land as well would invent a gradient from
−1.8 to −30 °C that is neither sea surface nor air, under a readout claiming it was one of them. The
147 pixels the sea cannot reach are lakes and estuaries the land layer happens to omit, Lake
Maracaibo the largest, and those are grown from the land around them instead and reported as land.

This is safe because the newer series is a strict *subset* of the old one — every pixel it covers,
WorldClim 2.1 covers too — so the fallback reproduces the old land mask exactly. The build asserts
that directly: new-tier plus fallback must equal the 1970–2000 land count, and a future revision
that grew the series past its old bounds would fail the build rather than move a coastline.

## How it works

**Geography is free.** `THREE.SphereGeometry` parameterises its surface as
`x = −r·cos(φ)·sin(θ)`, `y = r·cos(θ)`, `z = r·sin(φ)·sin(θ)` — which *is* the equirectangular
projection. Substituting `u = (lon+180)/360` and `v = (90−lat)/180` makes a plain lon/lat raster
line up with the sphere's own UVs. There is no reprojection, no polygon rasterising, no
GeoJSON-to-region joining anywhere in this project. The convention is written down once in
[`src/geo.ts`](src/geo.ts) and shared by the shader, the borders, and the hover readout.

**Months are continuous.** `scripts/build-data.ts` bakes one PNG per month into a 12-layer
`DataArrayTexture`; the shader samples the two bracketing layers and mixes them, wrapping December
into January. That single `mix` is what makes the slider glide rather than step.

**Temperature is one 8-bit channel, on purpose.** The GPU bilinear-filters this texture. A 16-bit
value split across two channels filters *incorrectly* — interpolating a high byte across a step
boundary produces garbage. One 8-bit channel filters correctly, at the cost of 0.44 °C of
quantisation, which is invisible in a heat map. The green channel carries the land mask.

**The encoded range is chosen to contain the data, not to look tidy.** −70…+42 °C brackets the
observed −68.5…+40.2. A symmetric −50…+50 looks neater and was wrong twice over: it clipped the
Antarctic plateau flat, and wasted the top tenth of every ramp on temperatures the Earth does not
have. The build asserts the bounds hold rather than clamping silently — which has already paid for
itself once: moving to 2015–2024 put July in Khuzestan, at the head of the Persian Gulf, at 40.2 °C,
the build refused it, and the top went from +40 to +42.

**The field is unlit.** No diffuse term touches the data. Shading a colour-mapped surface would make
one temperature read as two different colours depending on which way it faces, quietly breaking the
promise the legend makes. Depth comes from the silhouette, the borders, and a rim glow confined to
the limb.

**The legend cannot drift.** [`src/ramp.ts`](src/ramp.ts) defines the colour stops once and exports
them both as a GL lookup texture and as a CSS gradient. The renderer runs with output colour
conversion disabled, so the authored sRGB bytes reach the framebuffer untouched and the legend
is the same colour as the globe, not merely close to it.

**Land and sea are told apart by the mask, not by an extra asset.** The land mask has always been in
the texture's green channel; the shader now uses it to recess the ocean very slightly and to derive
a shoreline where the filtered mask crosses 0.5, at a width held constant in screen space by
`fwidth`. Turn country borders off and every coastline is still there. This is the one place
brightness is modulated over a colour-mapped surface, and it earns the exception twice: the
modulation is tied to a fixed boundary rather than to any value, and land and sea genuinely *are*
different measurements here, so drawing the seam is honest rather than decorative.

**Borders are real quads, not GL lines.** `LineBasicMaterial` cannot help: WebGL's `lineWidth` is
capped at 1 by every desktop driver, which is why the outlines used to vanish against a bright
surface. `LineSegments2` builds each segment as an instanced quad, so width is genuine and
resolution-independent — and it is cheap here, because the whole world is only 11,307 segments.
They are drawn twice, a dark wider pass under a bright narrower one, so a single line colour stays
legible over a ramp running from near-black violet to pale gold.

**The scale follows the view.** Relative mode stretches the ramp between the 5th and 95th
percentiles of the visible samples. This gives regional differences more contrast. Values beyond
the window share the endpoint colours, but hovering still shows the underlying reading.

[`src/exposure.ts`](src/exposure.ts) measures this by casting a fixed 48 × 28 grid of rays *through
the screen* rather than walking the data grid over the visible region. That choice is the whole
trick: screen-space sampling costs the same at every zoom level, where data-space iteration explodes
to a million texels exactly when you zoom out. It also inherits the frustum, the aspect ratio and
back-face occlusion for free, because it literally is the screen.

Three guards keep it from looking terrible, and each fixes something that genuinely went wrong
first: percentile clipping so one stray sample can't seize the scale, exponential smoothing so the
window settles like a camera's auto-exposure instead of strobing, and a minimum span so uniform
ocean doesn't get amplified into noise.

**The scrubber is the axis of the curve.** A pinned place's year is drawn in the timeline, directly
above the slider and to the same scale, so the thumb is the cursor of both and there is no second
axis to read. [`src/year.ts`](src/year.ts) fills it with the legend's own colours, so the curve, the
bar and the globe say the same thing, and never stretches less than 16 °C over its height: a
Singapore year looks as flat as it is. Under it runs a band of light, from the shortest day to the
longest. The points are the monthly means joined by straight lines, which is exactly what the
shader draws between them.

**"Same temperature" is a comparison, not a colour.** The shader is handed the pinned value and
lights every fragment within 1 °C of it, land against land and sea against sea, because air at 2 m
and the surface of the water are different measurements. Finding the same band by eye from the
colours is guesswork, since the ramp moves with the view. The share in words is counted over the
raster, each cell weighted by its area. In daylight mode it is the belt with the same day length,
within 15 minutes.

**The nearest border is not the owner.** The 1:110m outlines leave out every state smaller than
Luxembourg and most islands, so [`src/unlisted.ts`](src/unlisted.ts) lists those: going by the
nearest border, Lesbos would be in Turkey and Singapore in Malaysia. Any other land outside an
outline takes a country's name only if it can be reached from there over land cells, and is
otherwise "near" it.

**The first picture needs two months, not twelve.** The date on the scrubber sits between two
monthly fields, so those load first, the globe goes up, and the other ten follow outwards from the
date. Borders and relief come in behind it: neither changes a number. Until a month is in, its name
is dimmed, the globe shows bare ground for it and the reading says so. Decoding happens in a worker
([`src/decode.worker.ts`](src/decode.worker.ts)), so nothing of this drops a frame.

**A frame is drawn when something changed.** The loop in `globe.ts` compares everything that goes
into the picture with the last one drawn and goes to sleep when nothing differs. A globe left
standing costs nothing, where it used to cost as much as one being turned. The stars are why it
could not before, so they now twinkle only while the picture is moving anyway.

**Country names are DOM text, not geometry.** Real text rendering stays crisp at every zoom,
inherits the page font, and needs no glyph atlas, no SDF shader and no committed font file — which
matters when the app has to work with no network at all. The cost is that every visible label is
positioned by hand each frame, so [`src/labels.ts`](src/labels.ts) keeps that work off the layout
path: widths are measured exactly once at construction, and the frame loop only ever writes
`transform` and `opacity`.

Which names show is decided per frame — cull anything past the horizon, drop anything whose country
is too small on screen to be worth naming, then place the rest largest-first, skipping any that
would collide with one already placed. That ordering is what makes zooming feel right: small
countries appear as they grow past the threshold instead of fighting their neighbours for room.
Anchors come from an area-weighted centroid computed *on the sphere* — in lon/lat, Russia and Fiji
average their two halves into the middle of the wrong ocean.

**Diverging and sequential ramps are not interchangeable.** A diverging ramp claims its midpoint
means something; here that is 0 °C. A sequential ramp only claims low-to-high, which is the honest
choice for a window that floats with the view — otherwise a 30 °C Sahara renders deep blue simply
for being the coolest thing in frame. Thermal is diverging; magma, viridis and mono are sequential.

**Diverging ramps stay pinned to freezing.** Naively, white sits at the midpoint of whatever range
is in force, which is 0 °C only by coincidence — and never, now that the encoding runs −70…+42. So
the shader stretches each half of a diverging ramp independently about the position of 0 °C in the
current window (`zeroSplit`). White lands on freezing whatever the window, and when the window
doesn't straddle zero at all it degrades to a single half of the ramp, which is the right picture
for an all-warm view. The legend bar applies the identical remap to its CSS stops, so the white band
sits under the 0 °C tick rather than near it. Under a *sequential* palette the legend draws an
explicit 0 °C marker instead, handing back the reference the ramp gives up.

**The second field is computed, not stored.** Day length is `24/π · acos(cos H)`, where `cos H`
depends on nothing but latitude and the sun's declination — so [`src/fields.ts`](src/fields.ts)
adds a whole second layer to the globe without a byte of new data, a download or a build step. The
fragment shader derives it from its own `vUv.y` and one uniform; the same formula in
[`src/sun.ts`](src/sun.ts) feeds the hover readout and the auto-exposure histogram, sharing its
zenith constant with the GLSL by interpolation so the two cannot drift.

The polar cases, which cost `sunTimes` three branches, cost the field none. `sunTimes` must tell a
polar night from a midnight sun because it has a phrase to print; a field only wants hours, and
`clamp(cosH, -1, 1)` sends both to exactly the right end — 0 and 24. So the Arctic Circle draws
itself, as the latitude where the gradient reaches the top of the ramp and flattens.

**Which is why `zeroSplit` takes a pivot.** A diverging ramp claims its midpoint means something,
and day length has a reference every bit as real as freezing: 12 hours, the equinox. Pinning the
ramp's midpoint to it is the identical operation, so thermal's white band now welds itself to the
equinox in daylight mode exactly as it welds to 0 °C in temperature mode — and degrades the same
way, spending a single half of the ramp on a June view where nothing visible is under 12 hours.

Everything else in the globe eases, but the field switch does not. The month, the colour window and
the palette are all continuous, so cross-fading them reads as movement. A temperature morphing into
a duration would pass through values that are neither, under a legend labelling them in one unit or
the other — so the switch is a cut, and the auto-exposure is told to snap rather than ease across.

**Terrain is a second raster, two and a half times finer, and that is the point.** What looks wrong about a
coastline at full zoom is not blur. The shader draws it as the half-way crossing of a bilinear mask
and sizes the line with `fwidth`, a screen-space derivative, so the line stays one or two pixels
wide however far you zoom in. What degrades is the *contour it traces*: at 10 arcmin the half-way
crossing of the temperature field's own mask is a smoothly rounded lobe, so Norway's fjords read as
soft scallops. `controls.minDistance` puts about 1 arcmin under a pixel at full zoom, against a
10-arcmin grid — a tenfold magnification of the data cell, which is exactly what you see.

Coastline detail has nothing to do with how finely temperature is known, though, so it need not be
bought at the temperature field's twelve layers. [`src/terrain.ts`](src/terrain.ts) loads one extra
4-arcmin raster carrying a hillshade and a land coverage mask, and the shader takes the shoreline,
the land/sea brightness step and the ocean mute from that instead. The temperature mask still
decides which *measurement* the readout reports, because that genuinely is a 10-arcmin fact; the
terrain raster decides only what is drawn.

**The hillshade needs no land mask, by luck.** Natural Earth clips its shaded relief to the
coastline and leaves the ocean at 206 — the same byte it uses for level ground. So reading the
hillshade as a *signed* offset from 206 gives exactly zero over water and zero over flat land, and
something non-zero only where there is relief to show. There is no way for it to tint the sea, and
no mask is required to stop it.

The mask is rasterised rather than sampled, from the same Natural Earth land polygons the borders
come from — so the shoreline and the country outlines are finally derived from one source. A
scanline fill with an active edge table keeps the cost proportional to the edges crossing each row
rather than to every edge for every row. It is sampled 4 × 4 per output cell, because a one-bit mask
would put the contour on a staircase of whole 4-arcmin cells; coverage fractions locate it to about
one arcmin.

**Two things go wrong at the antimeridian, and a parity check cannot see either.** world-atlas does
not cut its polygons at ±180, so eleven segments in the 1:10m land layer step straight across it —
`179.698` to `-180.000` — and each maps to an edge spanning the entire raster, injecting one crossing
at a meaningless x. The crossing *count* stays even, so the fill still satisfies even-odd; only the
position is nonsense. It shows up as full-width stripes at exactly the latitudes of those segments:
−84.3 (Antarctica), 65–71 (Chukotka and Wrangel Island) and −16.5…−17.0 (Fiji, which straddles 180°
and breaks naive renderers constantly). Unwrapping each ring relative to its previous vertex removes
the jump; the ring then reaches a fraction of a degree past the seam, which a wrapped span fill
absorbs, the raster being a cylinder.

The second is Antarctica, and it is not an artefact at all. Its ring genuinely encircles the pole —
15,209 points running from −180 the whole way round to +180 and never returning — so unwrapped it is
an open curve, and filling an open curve is meaningless whatever rule you use. Closing it down
through the south pole makes it a polygon again, and the fill then covers the continent instead of
striping the latitudes its coast happens to sit at. It is the only such ring in the dataset, and the
build reports how many it closed so a future revision that adds one cannot pass unnoticed.

**Filled by winding number, not parity.** Even-odd is the tempting rule — a hole becomes just another
pair of crossings — but it is only sound when the polygons are disjoint, which puts the burden of
being disjoint on data nobody here controls. Winding counts each crossing with the sign of the edge
that made it, so an interior ring wound the other way subtracts and two rings that happen to overlap
still read as inside rather than cancelling into a hole.

**Shading a colour-mapped surface is a real cost, not a free win.** Everything above about the unlit
sphere still holds: brightness that varies with the ground makes one temperature read as two shades
on a mountainside, which is precisely what the no-diffuse rule exists to prevent. Relief earns its
exception by being tied to the ground rather than to any value, and by sitting behind the **relief**
toggle — turn it off and the surface is once again a pure function of what is measured.

**The globe can be bent into three dimensions, and the hillshade cannot do it.** *(Behind
`RELIEF_3D_ENABLED` in [`src/globe.ts`](src/globe.ts), off by default — see the note at the end of
this section.)* A shaded relief is
already a *derivative* of height — roughly how much a slope faces the light — so displacing geometry
by it would raise the lit flank of every ridge and sink the shaded one. `h` uses real elevation
instead, from [ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model), at 10
arcmin: coarse next to the hillshade, and deliberately so, because it is consumed by *vertices* and
silhouettes are made of mountain ranges rather than individual peaks.

Everest is 8.8 km against a 6371 km radius — 0.14%, thinner than the varnish on a schoolroom globe —
so the question is not whether to exaggerate but by how much. At about 25× the Himalaya, Andes,
Rockies, Alps and the Antarctic dome stand clear at the limb while a 500 m plateau stays the flat
thing it is.

Two things fall out of the sphere being unlit. Tessellation went from 192 × 96 to 1024 × 512 without
touching the shading budget, because flat-shaded quads are only visible where lighting reads a
per-face normal, and nothing here is lit. And the displaced vertices keep their original normals for
the same reason: deriving true ones would cost three texture fetches per vertex to light a surface
with no diffuse term. The country outlines *do* have to climb with the ground, though — otherwise a
raised Himalaya simply swallows the borders drawn across it, which loses the very thing that makes
the map readable.

The flag exists because of what the fine grid costs when the layer is *off*. Displacement needs
vertices to displace, and a 1024 × 512 sphere is 28 times the geometry of the 192 × 96 one on every
frame whether or not anything is being displaced. That is the part that wants more thought — the
displacement itself works — so the sphere goes back to its old tessellation and the control is not
offered until it does.

Its first casualty was worth finding, and outlived it. The hover readout used to raycast the sphere
*mesh*, and `intersectObject` tests every triangle: there is no BVH on a plain `Mesh`. At 36
thousand triangles nobody noticed; at a million it became the frame. The globe is a unit sphere, so
its intersection is a quadratic — O(1), exact rather than tessellated, and the same three lines the
auto-exposure sampler has used all along. That fix stands regardless of the flag.

**Switching the ocean off rescales the map, not just the pixels.** With `o` the sea is muted to a
flat ground — sea blue or neutral grey — and the land field reads on its own. Doing only that would disappoint, though: in
relative mode the colour window is set by an auto-exposure histogram over everything on screen, so
the ocean's narrow, warm range would go on owning the scale even while invisible, and the land would
stay squeezed into the slice of ramp it had before. So the sampler drops ocean hits in this mode
too. Over Europe in September the window goes from −2…+34 °C to −21…+36 °C — the same land, spread
over the whole ramp instead of two thirds of it.

That change can starve the histogram completely, since mid-Pacific there is no land in frame at all.
It needs no new guard: the existing minimum hit count, there for when the globe is spun almost off
screen, already holds the last good window rather than inventing one from four samples.

**The auto-exposure has a speed limit, because its target is discontinuous.** The colour window is
set from a percentile of the visible field, and a percentile is a threshold on a cumulative count:
while Antarctica contributes fewer rays than the tail allows it is ignored entirely, and the one ray
that tips it over moves the low end forty degrees in a single frame. Everything mid-ramp drops to
the cold end at once — the white-to-deep-blue snap you get sliding the pole into view.

Easing cannot fix that, because exponential easing moves fastest exactly when the jump is largest.
So the window is additionally capped at a fixed travel per second. Ordinary corrections are nowhere
near the cap and stay governed by the time constant, and only the leaps become glides.

**Sun times are in local solar time, not civil time.** The tooltip's second block is the other half
of why a place is the temperature it is: [`src/sun.ts`](src/sun.ts) computes sunrise, sunset and day
length for the cursor's latitude on the scrubbed date. It reports the clock you would get by putting
noon where the sun is actually highest, because a Stockholm sunrise "at 03:30" in June says more
about Sweden sitting an hour west of its own timezone, plus another hour of summer time, than about
the sky. Stripping both away leaves a number that describes the *place* — and, conveniently, needs
no timezone database and no longitude at all, since the geometry depends only on latitude and the
sun's declination.

Two details separate this from naïve spherical trigonometry. Sunrise is taken at a zenith of 90.833°
rather than 90°, because refraction lifts the sun's image about 34′ and you see the upper limb
16′ before the centre; and the equation of time — the ±16-minute gap between sundial and clock that
draws the analemma — is applied, so solar noon drifts through the year instead of being pinned to
12:00. Where the sun's daily circle never meets the horizon there is no solution at all, and that
absence *is* the polar case: the readout says "midnight sun" or "polar night" rather than inventing
a time. The day of year comes from the same `monthToDayOfYear` the scrubber's date label uses, so
the sunrise under the cursor is always the sunrise for the date printed beside the slider.

## Caveats

- **Readings are quantised to 0.44 °C**, so the tooltip's decimal is finer than the stored value.
  Invisible at full range, but stretching a narrow relative window over the whole ramp would expose
  it as terracing, so the shader dithers by a full quantisation step using interleaved gradient
  noise. Half a step only roughens the boundary between two plateaus; a full step makes their noise
  overlap, which is what actually lets the eye read a continuous gradient again.
- **In relative mode a colour is not comparable between views** — that is what "relative" means. The
  ramp change, the live numeric ticks and the 0 °C marker are all there to keep that legible; switch
  to absolute (`r`) whenever you need two views to mean the same thing.
- **Sunrise and sunset are given in local solar time**, so they will not match a local clock:
  subtract the longitude's offset from your timezone, and an hour more under summer time. Day length
  is the timezone-free figure. The page shows a date and no year, so it stands for the middle of a
  leap-year cycle: in any one year the day is within half a day of that, or two minutes of light at
  Stockholm's latitude.
- **The land layer moved by +0.61 °C on average** when it went from 1970–2000 to 1991–2020, with a
  clear Arctic-amplification gradient: +0.94 °C over land at 60–80° N against +0.32 °C in the
  southern tropics. 85% of land pixels changed by under 1 °C. The 294 pixel-months that moved more
  than 8 °C are almost all winter values on small islands in the Canadian Arctic Archipelago, where
  CRU's 0.5° interpolation has very little station data to work from — reported here rather than
  smoothed away.
- **It moved again, by +0.44 °C, going from 1991–2020 to 2015–2024** — area-weighted over land
  outside Antarctica, which stays where it was. The Arctic gradient is still there: +0.66 °C over
  land north of 60° N and +0.64 °C at 30–60° N, against +0.26 °C in the tropics. 83% of land pixels
  changed by under 1 °C. The 0.2% of land pixel-months that moved more than 3 °C are almost all
  Siberian Arctic winters, the Taymyr in February above all, where one year differs most from the
  next and ten years average that away least. The ocean moved by +0.19 °C, but that figure mixes
  the change of period with the change of product, v2 to v2.1, so it is not a clean climate signal.
- **This is climatology, not weather** — a ten-year average for each month, not any particular year.
- **Lakes follow Natural Earth's land layer.** The Great Lakes and the Caspian are inside it, so
  they draw as land — which happens to be what the climate field says too, since WorldClim covers
  both and the land tiers take precedence over the ocean. OISST v2.1, unlike v2, has values there
  too, but they are never used. The alternative would have the readout announce `land · 2 m air`
  over a pixel drawn and muted as sea.
- **The drawn coastline and the reported measurement disagree by up to a cell.** The shoreline is
  4-arcmin and the temperature mask is still 10-arcmin, so within roughly 9 km of a coast the
  readout can say `ocean · sea surface` over a pixel drawn as land. Halving `REL_W`/`REL_H` in
  `scripts/build-data.ts` trades detail back for consistency; raising them costs VRAM.
- **Reloads are free after the first.** The ~10 MB of rasters go into Cache Storage under a name
  taken from a digest of every file the build wrote, which `npm run data` stamps into `meta.json`.
  Rebuilding the data therefore invalidates the cache by construction rather than by convention, and
  a stale raster cannot be served alongside a fresh manifest because the two are the same fact.
  `meta.json` is never cached, since it carries the key.
- The globe needs WebGL 2 (`sampler2DArray`). The temperature field is ~56 MB of VRAM and the terrain
  raster another ~29 MB, both fixed regardless of zoom. On disk the terrain is 2.9 MB, most of it
  the hillshade. The grid is one constant pair in `scripts/build-data.ts`: doubling `REL_W`/`REL_H`
  gives 2 arcmin for about four times the download and the VRAM.

## Layout

```
src/main.ts             the start order, what is remembered, and what happens when it fails
scripts/build-data.ts   fetch → average → composite → encode; asserts the land mask, then georeferencing
src/field.ts            the twelve months, nearest first, feeding both the GPU texture and the readings
src/decode.ts           hands PNGs to a worker and gets bytes back; decode.worker.ts is the worker
src/terrain.ts          the hillshade and coastline raster — scenery, never sampled on the CPU
src/geo.ts              the sphere/raster convention, in one place
src/calendar.ts         the month axis: scrubber position ↔ day of the year, in one place
src/sun.ts              sunrise, sunset and day length, in local solar time
src/fields.ts           the two drawable quantities, and every place they differ
src/exposure.ts         auto-exposure: what is the hottest and coldest thing on screen right now
src/globe.ts            scene, shader, camera framing, raycast hover
src/stars.ts            the starfield, one draw call over a pool the amount slider draws a prefix of
src/ramp.ts             both colour ramps — single source of truth for shader and legend
src/place.ts            a pinned place without any screen: extremes, the turn of the light, links
src/pinned.ts           its name, reading and words, inside the timeline
src/year.ts             its curve, on the scrubber's axis
src/share.ts            how much of the Earth has a day this long, and how to say a share
src/flat.ts             the flat map for browsers without WebGL 2, loaded only there
src/countries.ts        TopoJSON → border lines, label anchors and the name of any point
src/unlisted.ts         the states and islands the outlines leave out
src/labels.ts           country names: project, cull, declutter, place
src/elevation.ts        real heights, for displacement — the hillshade is a derivative, not a height
src/cache.ts            the rasters in Cache Storage, keyed by a digest of the build that wrote them
src/persist.ts          camera and settings in localStorage, with every access guarded
test/                   run by `npm test`, against values worked out another way
src/ui.ts               masthead, settings and about, legend, transport, tooltip
.github/workflows/      build and publish to S3 on every push to master
```

`npm run data` finishes by checking known values (Sahara in July, Siberia in January, the equatorial
Pacific) against the composited field. These are georeferencing tests: a wrong longitude roll on the
ocean grid is invisible in summary statistics but lays the Pacific on top of Africa, and the checks
fail loudly when it does.

## Deploying

`.github/workflows/deploy.yml` builds on every push to `master` and syncs `dist/` to S3, then
invalidates CloudFront if a distribution id is configured. CI never runs `npm run data` — that
needs about 2 GB of raw WorldClim, NOAA and Natural Earth downloads which are gitignored. The
*baked* rasters under `public/data` are committed instead, so refreshing the climatology means
running `npm run data` locally and committing the PNGs it writes.

The bundle is uploaded in three passes, because its two halves want opposite cache policies.

| | |
|---|---|
| `assets/*` | `max-age=31536000, immutable` |
| `index.html`, `data/*`, `geo/*` | `max-age=0, must-revalidate` |

Vite fingerprints everything under `assets/`, so those URLs can never mean two different things and
they get the maximum. The rasters are the interesting case: they are 10 MB and they never change
between builds, which sounds like the textbook argument for a long TTL, and it is wrong here. The
app caches them itself in Cache Storage under a key derived from `meta.json`'s digest, so a reload
already costs no download; an HTTP cache permitted to serve a stale PNG would let a *new* cache
generation be filled with *old* pixels, which is the one failure that whole scheme exists to make
impossible. Revalidation costs a 304. Staleness costs a globe that is quietly wrong.

The pass ordering matters for the same reason: new assets go up *before* the new `index.html`, and
the superseded ones are swept *after* it, so there is never a moment when the published HTML points
at a bundle that is not there.

### Secrets

Set these under **Settings → Secrets and variables → Actions**:

| secret | |
|---|---|
| `AWS_ACCESS_KEY_ID` | deploy user's key |
| `AWS_SECRET_ACCESS_KEY` | deploy user's secret |
| `AWS_REGION` | the bucket's region, e.g. `eu-north-1` |
| `S3_BUCKET` | bucket name, no `s3://` |
| `CLOUDFRONT_DISTRIBUTION_ID` | optional; the invalidation step is skipped without it |

### AWS, once

CloudFront is not optional if the site is to be served as `https://world.sundbergsolutions.se` — an
S3 website endpoint speaks plain HTTP only, and a WebGL globe that fetches 10 MB of rasters over
plain HTTP loses Cache Storage as well, since it needs a secure context.

```bash
BUCKET=world.sundbergsolutions.se
REGION=eu-north-1

# 1. Bucket. No website hosting, no public access — CloudFront reaches it through an
#    origin access control, so the bucket itself never needs to be readable from the internet.
aws s3api create-bucket --bucket "$BUCKET" --region "$REGION"   --create-bucket-configuration LocationConstraint="$REGION"

# 2. Certificate. Must be in us-east-1 whatever the bucket's region — CloudFront only
#    reads certificates from there. Then add the CNAME it asks for to validate.
aws acm request-certificate --region us-east-1   --domain-name world.sundbergsolutions.se --validation-method DNS
```

Then, in the CloudFront console: create a distribution with that bucket as origin, **Origin access
control** (letting it update the bucket policy for you), **Redirect HTTP to HTTPS**, the
`CachingOptimized` managed cache policy, **Compress objects automatically** on, default root object
`index.html`, and `world.sundbergsolutions.se` as an alternate domain name with the certificate
above.

Compression is worth checking rather than assuming: it takes the JS bundle from 645 kB to about
175 kB and the TopoJSON from 108 kB to about 39 kB. It does nothing for the PNGs, which are already
compressed.

Finally, an IAM user for the workflow with exactly this policy and nothing more:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::world.sundbergsolutions.se" },
    { "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::world.sundbergsolutions.se/*" },
    { "Effect": "Allow",
      "Action": ["cloudfront:CreateInvalidation"],
      "Resource": "arn:aws:cloudfront::ACCOUNT_ID:distribution/DISTRIBUTION_ID" }
  ]
}
```

### DNS

One record, `world` in `sundbergsolutions.se`, `CNAME` to the distribution's `d111111abcdef8.cloudfront.net`.
