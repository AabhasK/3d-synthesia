# Hand skin bake

Run from this folder: `blender --background --factory-startup --python skin.py -- ../engine/public/stage/hand.dat <out>` (add `--cpu` to skip the oneAPI GPU attempt).
It needs Blender 5.x with Cycles and nothing beyond bpy and numpy. It prints progress, exits non-zero on error and took about 1 minute on an integrated GPU.
The script cuts a seam along the sides of the hand and fingers, unwraps the back and the palm as two low-stretch islands with a 6 px margin, and bakes procedural Cycles skin.
`hand-uv.bin` (gzip): uint32 vertex count, uint32 index count, uint16 source vertex per vertex, float32 uv pairs, uint16 indices. Seam vertices are duplicated.
The float32 block starts at byte 8 + 2 * count. When count is odd it is not 4-byte aligned, so copy it before making a Float32Array.
Read every other attribute from `hand.dat` through the source index. UVs follow the glTF and three.js convention with v up and `flipY` true.
`skin-color.webp` is sRGB albedo with no lighting. `skin-roughness.webp` is linear roughness in every channel.
`skin-normal.webp` is a tangent-space normal map in the OpenGL convention (+Y), baked against MikkTSpace tangents.
`preview.png` is a 900x900 Cycles render of the back of the hand from above, made with the baked maps.
Colours, crease strengths and noise scales are constants near the top of `skin.py` and in `skin_material()`.

# Sleeves

Run from the repository root: `blender --background --factory-startup --python art/sleeve.py -- public/sleeve`. Plain Python with NumPy gives the same files: `python art/sleeve.py public/sleeve`.
The script builds the cuffs and the folded sleeves of the four outfits and writes `garments.bin` and `twill.rgb`. It leaves `sleeve-bake.log` in the repository root.
