# Conformance

Checks that the C# and C++ cores do what the TypeScript core does. `generate.ts` runs the three.js demo's character through four motions (walking with a jump and a slow frame, high knees, hands on the dress, a spin with painted cloth), in a dress with a lining, a cape over it and a belt, with skin contact full, light and off, and writes down what went in and what came out. The other two repeat it and compare the solids, the skin the cloth meets, the handles, their motion, and the drawn points and normals.

Run these from the repository's root, after `npm install` in `threejs/`. The recording first:

```bash
npm --prefix threejs run conformance
```

C# (.NET 8):

```bash
dotnet run --project conformance/csharp -c Release -- conformance/recording.bin
```

C++ (any C++17 compiler):

```bash
mkdir -p conformance/cpp/build && c++ -std=c++17 -O2 -I unreal/OpenClothSim/Source/OpenClothSim/Public conformance/cpp/main.cpp -o conformance/cpp/build/conformance && conformance/cpp/build/conformance conformance/recording.bin
```

Handles and drawn points may differ by a millimetre. In practice they are the same number for number; compilers that fuse multiplications differ in the last bit of a few weights, which moves a few points by less than a tenth of a millimetre.
