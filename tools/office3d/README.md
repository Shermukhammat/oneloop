# The office's 3D models

The people and the furniture of the [Office](../../docs/src/user-guide.md#office)
are made by these scripts, with Blender as a Python package. The results are in
Git, as `frontend/models/people.glb` and `frontend/models/office.glb`, so
building and running oneloop needs nothing from this folder.

Run them only when you change a model. You need Python 3.13 and Node.js:

```sh
cd tools/office3d
python3.13 -m venv /tmp/blender
/tmp/blender/bin/pip install bpy==5.3.1 numpy==2.5.5
npm install --no-save --no-package-lock @gltf-transform/core@4.5.1 \
  @gltf-transform/extensions@4.5.1 @gltf-transform/functions@4.5.1

/tmp/blender/bin/python build.py people /tmp/people.glb
/tmp/blender/bin/python build.py office /tmp/office.glb
node pack.mjs /tmp/people.glb ../../frontend/models/people.glb
node pack.mjs /tmp/office.glb ../../frontend/models/office.glb
```

It takes about half a minute. The same scripts always give the same files, so
commit both together. To look at a model in Blender, add a third name to
`build.py`, such as `/tmp/people.blend`.

| File | What it makes |
| --- | --- |
| `build.py` | Puts everything together and writes the file |
| `people.py` | One body, and the hair and clothes that people choose from |
| `motion.py` | The skeleton and the movements, such as typing or waving |
| `furniture.py` | Desks, chairs, sofas, plants and the other furniture |
| `props.py` | Small things in someone's hands or on a desk |
| `sdf.py` | Turns round shapes, written as distances, into smooth surfaces |
| `pack.mjs` | Makes the file small |

The models hold no pictures. Each point has a color instead: in people, green is
the number of a part, such as the shirt or the hair, which the app then paints
in the person's own colors, and red is how much light reaches it.

`bpy` is Blender itself, under the GPL. It only runs here, and no part of it goes
into oneloop. The models are part of oneloop, under its license.
