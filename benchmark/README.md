# Benchmark

Times one step of the cloth, everything the component does in a frame: reading the bones, simulating, and writing the drawn points and normals to the mesh. Drawing on the graphics card is not in it.

The scene is the three.js demo's character in the dress (15,840 points, 21 solids): five seconds each of walking, high knees, hands on the dress and spinning, at 60 frames a second. It is run with 160, 320 and 640 handles, and with 640 once more for the `light` and `off` settings of `skin`. three.js and Unity do the same frames. The last column, `check`, is the sum of the drawn points at the end: when it is the same, they did the same work.

Close what else is busy first, and run one at a time. Run these from the repository's root, after `npm install` in `threejs/`.

## three.js

Opens a page that shows the results:

```bash
npm --prefix threejs run benchmark
```

## Unity

1. Write the scene to `benchmark/scene.bytes`:

   ```bash
   npm --prefix threejs run benchmark:scene
   ```

2. In a Unity project that has the package, copy `benchmark/unity` into `Assets`.
3. Build the two players (IL2CPP needs its module, from the Unity Hub). They go to the project's `Builds` folder:

   ```bash
   Unity -batchmode -quit -projectPath <project> -executeMethod BuildClothBenchmark.Run
   ```

4. Run each. It writes the results and quits:

   ```bash
   <player> -batchmode -scene <path to scene.bytes> -results <file to write>
   ```

   On a Mac the player is `ClothBenchmark.app/Contents/MacOS/` and the program in it.
