# Zokko Sparrow 3D

A Eurasian tree sparrow (_Passer montanus_) for the browser, life-size and built feather by feather from code. It hops, pecks, preens, bathes and flies to a perch. There are no model or texture files to download: the bird is generated when the page opens.

**Play with it now: [zokko-dev.github.io/zokko-sparrow-3d](https://zokko-dev.github.io/zokko-sparrow-3d/)** (about 0.2 MB)

Leave a tip: [ko-fi.com/zokko](https://ko-fi.com/zokko) · [日本語](README.ja.md)

![A tree sparrow standing on a perch](docs/images/hero.jpg)

|                                                                  |                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------- |
| ![Wings and tail spread, seen from above](docs/images/wings.jpg) | ![Picking up a seed](docs/images/peck.jpg)        |
| ![Close-up of the face](docs/images/face.jpg)                    | ![Fluffed up on a perch](docs/images/fluffed.jpg) |

![One hop in six frames: landing, pushing off from the toes, tucking the feet, reaching forward](docs/images/hop.jpg)

![Crouching, taking off, folding the wings on the upstroke and slowing down to land](docs/images/flight.jpg)

## Features

- Feathers, not a painted surface. About 4,700 body feathers at the default quality, plus every primary, secondary, tertial, covert and tail feather with its own bone. Wings fold the way a bird's do, with the feathers sliding over each other.
- Hops with real timing. Airborne, the center of mass follows gravity. On the ground, the dip of a landing becomes the next push-off, and planted toes do not slide. Hold W and it hops about three times, stops to look around, and goes on.
- Flight from push-off to landing: takeoff with the legs, bounding flight, banking, and braking onto a perch that it grips toe by toe.
- 48 actions, from a quick look around to a water bath. Left alone, it decides what to do next.
- Look inside: switch between the finished bird, the skeleton, the muscles and a color map of the feathers at any moment.
- 6 plumages, including a fledgling, worn feathers and a wet bird. Build, paleness and wear can be set separately.
- Light enough for a crowd. Four quality levels switch with distance, and birds share their shapes and textures.

![The same pose as a skeleton, with muscles, with the feather groups colored, and finished](docs/images/layers.jpg)

## Try it in the browser

Open [zokko-dev.github.io/zokko-sparrow-3d](https://zokko-dev.github.io/zokko-sparrow-3d/) in a browser with WebGL 2. Press **Play the opening scene** to watch the sparrow find a seed, eat it, get startled and fly up to a perch.

To run it on your own machine, you need Node.js 22.12 or later.

```sh
git clone https://github.com/zokko-dev/zokko-sparrow-3d.git
cd zokko-sparrow-3d
npm install
npm run dev        # http://localhost:5231/
```

| Key               |                                                                             |
| ----------------- | --------------------------------------------------------------------------- |
| W A S D           | Hop. Hold to keep going. In the air: steer                                  |
| Shift / Ctrl or N | Hurry without pausing / short, careful hops. In the air: speed up / descend |
| Space             | Tap to hop, hold to take off                                                |
| E                 | Fly to the spot you clicked, or to a nearby perch                           |
| F / Q             | Peck (hold to forage) / chirp                                               |
| G / R / T / B     | Preen / stretch / shake / bathe                                             |
| X / C / Z         | Alert (hold for the alarm call) / fluff up / sleep                          |
| V, drag, wheel    | Camera                                                                      |
| H                 | Hide the interface                                                          |

On a phone, the pad at the bottom left moves the bird. Tilt it a little for careful hops, and push past its edge to hurry. The round buttons at the bottom right hop (hold to fly), peck, preen, bathe and call. Tap a seed, a perch or the ground to choose it, then press Peck or Fly there. Drag to look around, pinch to zoom.

The interface is in English and Japanese. It follows the browser setting. Change it at the bottom of the page, or with `?lang=en` or `?lang=ja`. Other URL options: `?auto` lets the bird act on its own, `?quality=ultra` (or `high`, `medium`, `low`), `?seed=5`, and `?clean` starts without the interface.

## Use it in your own scene

Copy `src/sparrow` into a TypeScript project with three.js r188. It does not depend on the viewer, the keyboard or the camera.

```ts
import { Vector3 } from 'three'
import { Sparrow } from './sparrow/index.ts'

const sparrow = new Sparrow({ world, quality: 'high', seed: 1, autonomous: true })
sparrow.prepare(renderer) // draws the feather textures on the GPU, once, before the first frame
scene.add(sparrow.object)

// every frame, in seconds
sparrow.update(deltaTime)

sparrow.move(new Vector3(0, 0, 1), 0.8) // direction and speed in m/s; a zero vector stops
sparrow.peck(seed)
sparrow.flyTo(perch)
sparrow.setFluff(0.8)
sparrow.play('PreenWing')
sparrow.on((e) => e.type === 'chirp' && playSound())
```

- One unit is one meter. +Z is forward, +Y up, +X the bird's left.
- `world` tells the bird about ground height, perches, seeds, baths and obstacles. See [`SparrowWorld.ts`](src/sparrow/SparrowWorld.ts). Without it, the ground is flat.
- `move` changes gait with speed: below 0.22 m/s it stops after every hop, below 0.9 m/s it hops in short bursts, and above that it keeps going (up to 1.1 m/s on the ground).
- For crowds, call `sparrow.setScreenHeight(pixels)` to pick the detail level and set `sparrow.visible = false` when the bird is off screen.

## Downloads

The [Releases](https://github.com/zokko-dev/zokko-sparrow-3d/releases) page has the bird for other programs. Every file holds the body, 310 bones, textures and 49 animations: all 48 actions and one wingbeat.

| File                     | Contents                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `sparrow-3d-blender.zip` | Blender 5.3 file with materials and all animations as actions                                   |
| `sparrow-3d-fbx.zip`     | FBX meshes in three levels of detail, 49 animation files and the textures                       |
| `sparrow-3d-unreal.zip`  | Unreal Engine 5.9 project with a sample map. Copy `Content/Sparrow` to use the bird in your own |
| `sparrow.glb`            | Everything in one file, for Three.js, Godot, Unity and others that read glTF                    |

For a smaller file, or for another plumage, open **Quality and sound** in the panel and press **Export GLB**. That one (about 13 MB) has 7 animations: idle, look around, hop, peck, preen, fly to a perch and one wingbeat.

Fluffing, wetness, light shining through feathers, toes adapting to the ground, gaze and behavior run in code, so they are not part of these files.

## How it is made

| Path           | Contents                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------- |
| `src/sparrow/` | The bird. Start with `Sparrow.ts`                                                               |
| `src/viewer/`  | Viewer: stage, camera, controls, panel, calls                                                   |
| `tests/`       | Checks for size, bone lengths, hops, flight, foraging, every action and repeatability           |
| `tools/`       | Browser checks, frame times, contact sheets and the files for Releases. They need Google Chrome |

Motion is computed in fixed steps of 1/120 s and interpolated for display, so it does not depend on the frame rate. The same seed gives the same behavior.

```sh
npm test                  # no browser needed
npm run dev               # keep this running for the next three
npm run test:browser      # input, pausing, quality switching, cleaning up
node tools/bench.mjs      # frame times per quality level
tools/release.sh          # the files for Releases. Also needs Blender, Unreal Engine and uv
```

### What it is based on

- Size: folded wing 68 mm, tarsus 18 mm, wingspan 221 mm, length 149 mm, 24 g.
- Flight and tail feather lengths follow a specimen from Japan, [Featherbase](https://www.featherbase.info/) #5211.
- Shape and markings were checked by eye against photos on Wikimedia Commons. No photos are included.
- No measurements of a tree sparrow's hopping rate turned up, so it is scaled down from figures for the magpie: about 6 hops per second at full speed.
- Joint lengths the sources do not give, wingbeat amplitude and the speed of head movements are estimates.

## Known limits

- It has only been tested in Chrome on an Apple M5 Pro, where all quality levels run at 60 fps at 2880×1800. Safari, Firefox and Windows are untested, and the touch controls have only been tried on an emulated phone, so reports are welcome.
- The motion has not been compared side by side with footage of real sparrows.
- There are two calls. The chirp is a single sound, varied slightly each time, and the alarm call is a simple synthesized one.
- Wings can pass through objects in flight. The bird only plans around obstacles before it takes off.
- When the neck is stretched all the way out, the feathers on it stretch slightly too.
- The muscle view is a diagram. Its tint comes from animation controls, not from measured forces.

## License

[MIT](LICENSE), for the code and for everything it generates. You can use the sparrow in your own games and videos, including commercial ones.

The chirp (`src/viewer/chirp.mp3`) was generated with Stable Audio 3. Stability AI's [license](https://stability.ai/community-license-agreement) does not allow such sounds to be used for creating or improving other foundation models.

Much of the code was written with Claude. If a store asks about AI-generated content, treat the sparrow as AI-assisted. It uses [three.js](https://threejs.org/) (MIT).
