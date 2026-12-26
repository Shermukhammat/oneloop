"""Builds the office's 3D models with Blender.

    python build.py people out.glb [out.blend]
    python build.py office out.glb [out.blend]

Needs Python with the bpy and numpy packages; README.md has the whole recipe.
"""

import multiprocessing
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy
import numpy as np
from mathutils import Matrix

import furniture
import motion
import people
import props
import sdf

STILL = ("eyes", "brows", "mouth", "root")


def _shape(name):
    _, f, (lo, hi), h, _ = people.PARTS[name]
    return name, sdf.mesh(f, lo, hi, h)


def shapes():
    """The dense quads of every part of a person, on all cores."""
    with multiprocessing.get_context("fork").Pool() as pool:
        return dict(pool.map(_shape, list(people.PARTS), chunksize=1))


def thin_out(name, points, quads, triangles):
    """Blender's decimation: the same surface with far fewer triangles."""
    me = bpy.data.meshes.new(name)
    me.from_pydata(points.tolist(), [], quads.tolist())
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("thin", "DECIMATE")
    mod.ratio = min(1.0, triangles / (2 * len(quads)))
    mod.use_collapse_triangulate = True
    out = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    out.name = name
    co = np.empty(len(out.vertices) * 3)
    out.vertices.foreach_get("co", co)
    return out, co.reshape(-1, 3)


def paint(me, ao, region):
    """Red = ambient occlusion, green = region number / 16."""
    layer = me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
    rgba = np.ones((len(ao), 4), np.float32)
    rgba[:, 0] = ao
    rgba[:, 1] = region / 16
    rgba[:, 2] = 0
    layer.data.foreach_set("color", rgba.ravel())


def armature():
    data = bpy.data.armatures.new("Person")
    ob = bpy.data.objects.new("Person", data)
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode="EDIT")
    for name, (head, tail, parent) in motion.REST.items():
        bone = data.edit_bones.new(name)
        bone.head, bone.tail = head.tolist(), tail.tolist()
        bone.roll = 0.0
        if parent:
            bone.parent = data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    for bone in ob.pose.bones:
        bone.rotation_mode = "QUATERNION"
    return ob


def animate(rig, name):
    turns, hips = motion.sample(name)
    rest = {b.name: np.array(b.matrix_local.to_3x3()) for b in rig.data.bones}
    action = bpy.data.actions.new(name)
    action.use_fake_user = True
    slot = action.slots.new(id_type="OBJECT", name=rig.name)
    bag = action.layers.new("Layer").strips.new(type="KEYFRAME").channelbag(slot, ensure=True)
    frames = np.arange(len(hips), dtype=float)

    def curve(path, index, values):
        fc = bag.fcurves.new(path, index=index)
        fc.keyframe_points.add(len(frames))
        fc.keyframe_points.foreach_set("co", np.stack([frames, values], 1).ravel())
        fc.keyframe_points.foreach_set("interpolation", [1] * len(frames))
        fc.update()

    for bone, (_, _, parent) in motion.REST.items():
        if bone in STILL:
            continue
        before = turns[parent] if parent else np.broadcast_to(np.eye(3), turns[bone].shape)
        local = rest[bone].T @ np.transpose(before, (0, 2, 1)) @ turns[bone] @ rest[bone]
        quats = np.array([Matrix(m.tolist()).to_quaternion()[:] for m in local])
        for i in range(1, len(quats)):
            if quats[i] @ quats[i - 1] < 0:
                quats[i] = -quats[i]
        for k in range(4):
            curve(f'pose.bones["{bone}"].rotation_quaternion', k, quats[:, k])
    offset = (hips - motion.JOINT["hips"]) @ rest["hips"]
    for k in range(3):
        curve('pose.bones["hips"].location', k, offset[:, k])
    return action, slot


def build_people(out, blend=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = motion.FPS
    rig = armature()
    material = bpy.data.materials.new("person")
    parts = people.PARTS
    dense = shapes()
    total = 0
    for name, (region, f, _, _, triangles) in parts.items():
        me, points = thin_out(name, *dense[name], triangles)
        nrm = sdf.normals(f, points)
        ao = sdf.occlusion(people.body, points + nrm * 0.002, nrm)
        paint(me, ao, region)
        shares = people.weights(name, points)
        me.vertices.foreach_set("co", people.settle(points).ravel())
        me.shade_smooth()
        me.normals_split_custom_set_from_vertices(nrm.tolist())
        me.materials.append(material)
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = rig
        ob.modifiers.new("rig", "ARMATURE").object = rig
        names = list(shares)
        table = np.stack([np.broadcast_to(shares[n], len(points)) for n in names], 1)
        keep = np.argsort(-table, axis=1)[:, :4]
        mask = np.zeros_like(table, bool)
        np.put_along_axis(mask, keep, True, axis=1)
        table = np.where(mask & (table > 0.004), table, 0)
        table /= table.sum(axis=1, keepdims=True)
        for j, bone in enumerate(names):
            used = np.nonzero(table[:, j])[0]
            if len(used):
                group = ob.vertex_groups.new(name=bone)
                for i in used:
                    group.add([int(i)], float(table[i, j]), "REPLACE")
        total += len(me.polygons)
    rig.animation_data_create()
    for name in motion.CLIPS:
        action, slot = animate(rig, name)
    rig.animation_data.action = action
    rig.animation_data.action_slot = slot
    if blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend), compress=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(out), export_format="GLB", export_yup=True, export_apply=False,
        export_animations=True, export_animation_mode="ACTIONS", export_force_sampling=True, export_frame_step=1,
        export_optimize_animation_size=True, export_anim_single_armature=True, export_reset_pose_bones=True,
        export_skins=True, export_influence_nb=4, export_all_influences=False, export_morph=False,
        export_normals=True, export_texcoords=False, export_tangents=False, export_materials="PLACEHOLDER",
        export_vertex_color="NAME", export_vertex_color_name="Color", export_all_vertex_colors=False,
        export_lights=False, export_cameras=False, export_extras=False, export_def_bones=False,
    )
    print(f"people: {len(parts)} parts, {total} triangles, {len(motion.CLIPS)} clips -> {out} ({os.path.getsize(out) // 1024} KB)")


def build_office(out, blend=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    total = 0
    makers = furniture.ALL + props.ALL
    for make in makers:
        ob = make()
        total += len(ob.data.polygons)
    material = bpy.data.materials.new("office")
    for ob in bpy.context.scene.objects:
        ob.data.materials.clear()
        ob.data.materials.append(material)
    if blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend), compress=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(out), export_format="GLB", export_yup=True, export_animations=False, export_skins=False,
        export_normals=True, export_texcoords=True, export_tangents=False, export_materials="PLACEHOLDER",
        export_vertex_color="NAME", export_vertex_color_name="Color", export_all_vertex_colors=False,
        export_lights=False, export_cameras=False, export_extras=False,
    )
    print(f"office: {len(makers)} pieces, {total} triangles -> {out} ({os.path.getsize(out) // 1024} KB)")


if __name__ == "__main__":
    what, out = sys.argv[1], sys.argv[2]
    {"people": build_people, "office": build_office}[what](out, *sys.argv[3:])
