"""Turns the exported GLB files into a Blender file and FBX files. Run by tools/release.sh, in Blender 5.3:

blender -b --factory-startup --python tools/blender.py -- blend GLB_DIR OUT.blend TEXTURE_DIR RATES.json
blender -b OUT.blend --python tools/blender.py -- mesh GLB_DIR FBX_DIR
blender -b OUT.blend --python tools/blender.py -- anim FBX_DIR PART PARTS
"""
import bpy, json, math, os, sys
from mathutils import Matrix, Vector

FPS = 60
# In Blender the bird is in meters and faces -Y. The FBX files are in centimeters and face +X, which Unreal Engine expects.
# The data itself is converted, so that no node of the file carries a scale or a rotation
TO_CM = 100
CONVERT = Matrix.Scale(TO_CM, 4) @ Matrix.Rotation(math.pi / 2, 4, 'Z')


def curves(action):
    return [c for layer in action.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]


def edit_keys(curve, change):
    """Applies change(frame, value) to every key"""
    n = len(curve.keyframe_points)
    co = [0.0] * (2 * n)
    curve.keyframe_points.foreach_get('co', co)
    for i in range(n):
        co[2 * i], co[2 * i + 1] = change(co[2 * i], co[2 * i + 1])
    curve.keyframe_points.foreach_set('co', co)
    curve.update()


def complete(action, standing):
    """Gives every bone a key. Otherwise a bone would keep the pose of whichever action was shown before"""
    bag = action.layers[0].strips[0].channelbags[0]
    has = {c.data_path for c in bag.fcurves}
    for bone, (location, rotation) in standing.items():
        for prop, values in (('location', location), ('rotation_quaternion', rotation)):
            path = f'pose.bones["{bone}"].{prop}'
            if path in has:
                continue
            for i, v in enumerate(values):
                bag.fcurves.new(path, index=i, group_name=bone).keyframe_points.insert(0, v)


def load(path):
    """Imports a GLB. Returns its armature and its meshes, all of them deformed by bones"""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path, bone_heuristic='BLENDER', disable_bone_shape=True)
    new = [o for o in bpy.data.objects if o not in before]
    rig = next(o for o in new if o.type == 'ARMATURE')
    meshes = sorted((o for o in new if o.type == 'MESH'), key=lambda o: o.name)
    # The eyes hang on bones as separate objects. Give them weights like the rest, which every program can read
    rig.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    for o in meshes:
        if o.parent_type != 'BONE':
            continue
        bone, place = o.parent_bone, o.matrix_world.copy()
        # Unreal Engine ignores upper and lower case, so a mesh EyeL would clash with the bone eyeL
        o.name = o.data.name = f'Eyeball{bone[-1]}'
        o.parent_type, o.parent_bone = 'OBJECT', ''
        o.matrix_parent_inverse.identity()
        o.matrix_basis.identity()
        o.data.transform(place)
        o.vertex_groups.new(name=bone).add(range(len(o.data.vertices)), 1, 'REPLACE')
        o.modifiers.new('Armature', 'ARMATURE').object = rig
    rig.data.pose_position = 'POSE'
    return rig, meshes


def rate(action):
    """Frames per second. Actions with quick wingbeats have keys on half frames too"""
    return 2 * FPS if any(k.co[0] % 1 for c in curves(action)[:40] for k in c.keyframe_points[:4]) else FPS


def blend(release, out, textures, rates):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps, scene.render.fps_base = FPS, 1
    scene.unit_settings.system, scene.unit_settings.length_unit = 'METRIC', 'MILLIMETERS'
    # The file without clips shows the standing pose. Clips leave out the bones that stay in it
    still, extra = load(f'{release}/lod/sparrow_1.glb')
    standing = {b.name: (b.location.copy(), b.rotation_quaternion.copy()) for b in still.pose.bones}
    for o in [still, *extra]:
        bpy.data.objects.remove(o)
    bpy.ops.outliner.orphans_purge(do_recursive=True)
    rig, meshes = load(f'{release}/sparrow.glb')
    rig.show_in_front, rig.data.display_type = True, 'STICK'
    rig.data.name = 'Sparrow'

    for track in list(rig.animation_data.nla_tracks):
        rig.animation_data.nla_tracks.remove(track)
    for a in bpy.data.actions:
        if a.name == 'WingBeat':
            # One beat lasts 1/18 s, which falls between frames. Spread its 32 samples over 32 frames instead
            for c in curves(a):
                edit_keys(c, lambda t, v: (round(t / FPS * 18 * 32), v))
            a.use_cyclic = True
        complete(a, standing)
        a.use_fake_user = a.use_frame_range = True
        a.frame_start, a.frame_end = 0, round(max(c.range()[1] for c in curves(a)))
    show(rig, bpy.data.actions['IdleGround'])
    with open(rates, 'w') as f:
        json.dump({a.name: rate(a) for a in bpy.data.actions}, f)

    os.makedirs(textures, exist_ok=True)
    for image in bpy.data.images:
        if not image.packed_file:
            continue
        image.name = 'T_Sparrow_Normal' if image.colorspace_settings.name == 'Non-Color' else 'T_Sparrow_BaseColor'
        with open(f'{textures}/{image.name}.png', 'wb') as f:
            f.write(image.packed_file.data)
        image.filepath = image.filepath_raw = f'//{image.name}.png'

    # A camera and light, so that the file shows something as soon as it is opened or rendered
    stage = bpy.data.collections.new('Preview')
    scene.collection.children.link(stage)
    camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
    camera.data.lens, camera.data.clip_start = 85, 0.01
    camera.location = (0.3, -0.36, 0.11)
    camera.rotation_euler = (Vector((0, 0.012, 0.04)) - camera.location).to_track_quat('-Z', 'Y').to_euler()
    sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN'))
    sun.data.energy, sun.data.angle = 3, 0.1
    sun.rotation_euler = (math.radians(42), 0, math.radians(35))
    for o in (camera, sun):
        stage.objects.link(o)
    scene.camera = camera
    world = scene.world = bpy.data.worlds.new('World')
    world.color = (0.6, 0.58, 0.54)
    if world.node_tree:
        for n in world.node_tree.nodes:
            if n.type == 'BACKGROUND':
                n.inputs[0].default_value = (0.6, 0.58, 0.54, 1)
    scene.render.resolution_x, scene.render.resolution_y = 1200, 900
    bpy.ops.outliner.orphans_purge(do_recursive=True)
    bpy.ops.wm.save_as_mainfile(filepath=out, compress=True, relative_remap=False)
    print('RELEASE', len(bpy.data.actions), 'actions', len(rig.data.bones), 'bones', [(o.name, len(o.data.vertices)) for o in meshes])


def show(rig, action):
    data = rig.animation_data or rig.animation_data_create()
    data.action, data.action_slot = action, action.slots[0]
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 0, int(action.frame_range[1])
    scene.frame_set(0)


def convert(rig, meshes, actions=()):
    rig.data.pose_position = 'REST'
    rig.data.transform(CONVERT)
    for m in {o.data for o in meshes}:
        m.transform(CONVERT)
    rig.data.pose_position = 'POSE'
    for a in actions:
        for c in curves(a):
            if c.data_path.endswith('.location'):
                edit_keys(c, lambda t, v: (t, v * TO_CM))
    scene = bpy.context.scene
    scene.unit_settings.scale_length = 0.01
    # Unreal Engine takes a node of this name for the armature itself, not for one more bone
    rig.name = rig.data.name = 'Armature'


def write(path, objects, **options):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.fbx(
        filepath=path, use_selection=True, global_scale=1, apply_unit_scale=True, apply_scale_options='FBX_SCALE_NONE',
        axis_forward='-Z', axis_up='Y', use_space_transform=True, bake_space_transform=False,
        add_leaf_bones=False, use_armature_deform_only=False, primary_bone_axis='Y', secondary_bone_axis='X', armature_nodetype='NULL',
        path_mode='STRIP', embed_textures=False, use_custom_props=False, **options)


def write_mesh(path, rig, meshes):
    write(path, [rig, *meshes], object_types={'ARMATURE', 'MESH'}, use_mesh_modifiers=False, mesh_smooth_type='FACE', use_triangles=True,
          bake_anim=False, colors_type='SRGB')
    print('RELEASE', os.path.basename(path), sum(len(p.vertices) - 2 for o in meshes for p in o.data.polygons), 'triangles')


def scene_bird():
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    return rig, [o for o in bpy.data.objects if o.type == 'MESH']


def mesh(release, out):
    rig, meshes = scene_bird()
    rig.animation_data_clear()
    for b in rig.pose.bones:
        b.matrix_basis.identity()
    lods = []
    for i in (1, 2):
        other, coarse = load(f'{release}/lod/sparrow_{i}.glb')
        for o in coarse:
            # The bones are the same at every level, so all levels can hang on one armature
            o.parent = rig
            o.modifiers['Armature'].object = rig
            o.data.transform(CONVERT)
            o.name = f'{o.name.split(".")[0]}_LOD{i}'
        bpy.data.objects.remove(other)
        lods.append(coarse)
    convert(rig, meshes)
    for i, group in enumerate([meshes, *lods]):
        for o in group:
            for slot in o.material_slots:
                # Imported again, so Blender has numbered the names of the same materials
                slot.material = bpy.data.materials[slot.material.name.split('.')[0]]
        write_mesh(f'{out}/mesh/SK_Sparrow_LOD{i}.fbx', rig, group)


def anim(out, part, parts):
    rig, meshes = scene_bird()
    names = sorted(a.name for a in bpy.data.actions)
    # Deal out the long ones evenly
    names.sort(key=lambda n: -sum(len(c.keyframe_points) for c in curves(bpy.data.actions[n])))
    mine = [bpy.data.actions[n] for n in names[int(part)::int(parts)]]
    for o in meshes:
        bpy.data.objects.remove(o)
    convert(rig, [], mine)
    for a in mine:
        show(rig, a)
        write(f'{out}/anim/AS_Sparrow_{a.name}.fbx', [rig], object_types={'ARMATURE'}, bake_anim=True, bake_anim_use_all_bones=True,
              bake_anim_use_nla_strips=False, bake_anim_use_all_actions=False, bake_anim_force_startend_keying=True,
              bake_anim_step=FPS / rate(a), bake_anim_simplify_factor=0.2)
    print('RELEASE', len(mine), 'clips')


stage, *rest = sys.argv[sys.argv.index('--') + 1:]
dict(blend=blend, mesh=mesh, anim=anim)[stage](*rest)
