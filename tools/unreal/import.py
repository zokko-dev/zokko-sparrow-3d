"""Imports the FBX files and textures into an Unreal Engine 5.9 project and builds materials and a small map.
Run by tools/release.sh, inside the engine. SPARROW_FBX and SPARROW_RATES are the folder and the file made by tools/blender.py"""
import glob, json, os
import unreal as u

SRC, BASE = os.environ['SPARROW_FBX'], '/Game/Sparrow'
RATES = json.load(open(os.environ['SPARROW_RATES']))
store, tools, graph = u.EditorAssetLibrary, u.AssetToolsHelpers.get_asset_tools(), u.MaterialEditingLibrary
meshes = u.get_editor_subsystem(u.SkeletalMeshEditorSubsystem)
SCREEN = (1.0, 0.3, 0.1)  # height on screen at which each level of detail takes over


def log(*a):
    u.log('SPARROW ' + ' '.join(str(x) for x in a))


def bring(jobs):
    """Imports files. jobs: (file, folder, options)"""
    tasks = []
    for file, folder, options in jobs:
        t = u.AssetImportTask()
        t.set_editor_properties(dict(filename=file, destination_path=f'{BASE}/{folder}', destination_name=os.path.basename(file).split('.')[0].replace('_LOD0', ''),
                                     automated=True, save=False, replace_existing=True))
        if options:
            t.set_editor_property('options', options)
        tasks.append(t)
    tools.import_asset_tasks(tasks)
    out = [store.load_asset(f'{t.destination_path}/{t.destination_name}') for t in tasks]
    assert all(out), [str(t.destination_name) for t, x in zip(tasks, out) if not x]
    return out


def textures():
    color, normal = bring([(f'{SRC}/textures/T_Sparrow_{n}.png', 'Textures', None) for n in ('BaseColor', 'Normal')])
    # The feather tips are cut out with the alpha channel. Keep their area the same in the smaller mipmaps
    color.set_editor_properties(dict(srgb=True, compression_settings=u.TextureCompressionSettings.TC_BC7, do_scale_mips_for_alpha_coverage=True,
                                     alpha_coverage_thresholds=u.Vector4(0, 0, 0, 0.42), lod_group=u.TextureGroup.TEXTUREGROUP_CHARACTER))
    # The files use the OpenGL convention
    normal.set_editor_properties(dict(srgb=False, compression_settings=u.TextureCompressionSettings.TC_NORMALMAP, flip_green_channel=True,
                                      lod_group=u.TextureGroup.TEXTUREGROUP_CHARACTER_NORMAL_MAP))
    return color, normal


def material(name, roughness, specular=0.5, maps=None, skinned=True, color=None, **settings):
    path = f'{BASE}/Materials/{name}'
    m = store.load_asset(path) if store.does_asset_exist(path) else tools.create_asset(name, f'{BASE}/Materials', u.Material, u.MaterialFactoryNew())
    graph.delete_all_material_expressions(m)
    m.set_editor_properties(dict(used_with_skeletal_mesh=skinned, **settings))
    row = [0]

    def node(kind, **k):
        n = graph.create_material_expression(m, getattr(u, 'MaterialExpression' + kind), -300 - 260 * (row[0] % 4), 130 * row[0])
        row[0] += 1
        n.set_editor_properties(k)
        return n

    def link(a, out, b, pin):
        assert graph.connect_material_expressions(a, out, b, pin), (name, pin)

    def pin(a, out, prop):
        assert graph.connect_material_property(a, out, getattr(u.MaterialProperty, 'MP_' + prop)), (name, prop)

    if color:
        base = node('VectorParameter', parameter_name='Color', default_value=u.LinearColor(*color, 1))
    else:
        # Vertex colors arrive as 8-bit sRGB, which the engine does not convert
        vertex, base = node('VertexColor'), node('Power', const_exponent=2.2)
        link(vertex, '', base, 'Base')
    if maps:
        texture = node('TextureSampleParameter2D', parameter_name='BaseColor', texture=maps[0], sampler_type=u.MaterialSamplerType.SAMPLERTYPE_COLOR)
        normal = node('TextureSampleParameter2D', parameter_name='Normal', texture=maps[1], sampler_type=u.MaterialSamplerType.SAMPLERTYPE_NORMAL)
        tint, base = base, node('Multiply')
        link(texture, 'RGB', base, 'A')
        link(tint, '', base, 'B')
        pin(texture, 'A', 'OPACITY_MASK')
        pin(normal, 'RGB', 'NORMAL')
    pin(base, '', 'BASE_COLOR')
    pin(node('ScalarParameter', parameter_name='Roughness', default_value=roughness), '', 'ROUGHNESS')
    pin(node('ScalarParameter', parameter_name='Specular', default_value=specular), '', 'SPECULAR')
    if settings.get('shading_model') == u.MaterialShadingModel.MSM_CLEAR_COAT:
        pin(node('Constant', r=1.0), '', 'CUSTOM_DATA0')
        pin(node('Constant', r=0.03), '', 'CUSTOM_DATA1')
    graph.recompile_material(m)
    return m


def materials(maps):
    feather = dict(maps=maps, blend_mode=u.BlendMode.BLEND_MASKED, two_sided=True, opacity_mask_clip_value=0.42)
    return dict(
        # At full strength, reflections of the sky turn the black and chestnut feathers gray
        BodyFeather=material('M_Sparrow_BodyFeather', 0.9, 0.12, **feather),
        FlightFeather=material('M_Sparrow_FlightFeather', 0.68, 0.2, **feather),
        Down=material('M_Sparrow_Down', 1.0, 0.12),
        Keratin=material('M_Sparrow_Keratin', 0.5),
        Eye=material('M_Sparrow_Eye', 0.5, shading_model=u.MaterialShadingModel.MSM_CLEAR_COAT),
    )


def bird(slots):
    ui = u.FbxImportUI()
    ui.set_editor_properties(dict(automated_import_should_detect_type=False, mesh_type_to_import=u.FBXImportType.FBXIT_SKELETAL_MESH,
                                  original_import_type=u.FBXImportType.FBXIT_SKELETAL_MESH, import_mesh=True, import_as_skeletal=True, import_animations=False,
                                  import_materials=False, import_textures=False, create_physics_asset=False))
    ui.skeletal_mesh_import_data.set_editor_properties(dict(
        import_mesh_lods=False, import_morph_targets=False, normal_import_method=u.FBXNormalImportMethod.FBXNIM_IMPORT_NORMALS,
        vertex_color_import_option=u.VertexColorImportOption.REPLACE, convert_scene=True, convert_scene_unit=False, force_front_x_axis=False,
        import_uniform_scale=1.0, threshold_position=1e-5, threshold_uv=1e-6))
    mesh, = bring([(f'{SRC}/mesh/SK_Sparrow_LOD0.fbx', 'Mesh', ui)])
    for i in (1, 2):
        assert meshes.import_lod(mesh, i, f'{SRC}/mesh/SK_Sparrow_LOD{i}.fbx') == i
    for i, size in enumerate(SCREEN):
        meshes.set_lod_properties(mesh, i, {'ScreenSize': f'(Default={size})'})
    used = list(mesh.materials)
    for m in used:
        m.set_editor_property('material_interface', slots[str(m.material_slot_name)])
    mesh.set_editor_property('materials', used)
    half = mesh.get_bounds().box_extent
    log('mesh', [meshes.get_num_verts(mesh, i) for i in range(3)], 'vertices', [str(m.material_slot_name) for m in used], 'size cm', [round(v * 2, 1) for v in half.to_tuple()])
    return mesh


def clips(skeleton):
    jobs = []
    for f in sorted(glob.glob(f'{SRC}/anim/*.fbx')):
        ui = u.FbxImportUI()
        ui.set_editor_properties(dict(automated_import_should_detect_type=False, mesh_type_to_import=u.FBXImportType.FBXIT_ANIMATION,
                                      original_import_type=u.FBXImportType.FBXIT_ANIMATION, import_mesh=False, import_as_skeletal=True, import_animations=True,
                                      import_materials=False, import_textures=False, skeleton=skeleton))
        ui.anim_sequence_import_data.set_editor_properties(dict(
            use_default_sample_rate=False, custom_sample_rate=RATES[os.path.basename(f)[11:-4]], animation_length=u.FBXAnimationLengthImportType.FBXALIT_EXPORTED_TIME,
            import_bone_tracks=True, remove_redundant_keys=False, convert_scene=True, force_front_x_axis=False, import_uniform_scale=1.0))
        jobs.append((f, 'Anim', ui))
    out = bring(jobs)
    log(len(out), 'clips', round(sum(a.get_play_length() for a in out), 1), 's')
    return {str(a.get_name())[11:]: a for a in out}


def studio(mesh, anims):
    """A map with the bird in a few actions, so that opening the project shows something"""
    levels, actors = u.get_editor_subsystem(u.LevelEditorSubsystem), u.get_editor_subsystem(u.EditorActorSubsystem)
    path = f'{BASE}/Maps/Studio'
    if store.does_asset_exist(path):
        store.delete_asset(path)
    levels.new_level(path)
    add = lambda kind, at=(0, 0, 0), turn=(0, 0, 0): actors.spawn_actor_from_class(kind, u.Vector(*at), u.Rotator(roll=turn[0], pitch=turn[1], yaw=turn[2]))
    floor = add(u.StaticMeshActor)
    floor.set_actor_scale3d(u.Vector(40, 40, 1))
    floor.static_mesh_component.set_static_mesh(u.load_asset('/Engine/BasicShapes/Plane'))
    floor.static_mesh_component.set_material(0, material('M_Ground', 0.95, 0.2, skinned=False, color=(0.4, 0.36, 0.3)))
    sun = add(u.DirectionalLight, turn=(0, -46, 215))
    sun.light_component.set_editor_properties(dict(intensity=2.4, atmosphere_sun_light=True))
    add(u.SkyAtmosphere)
    sky = add(u.SkyLight)
    sky.light_component.set_editor_properties(dict(real_time_capture=True, intensity=0.6))
    for name, at, yaw in (('IdleGround', (4, 0), 40), ('Peck', (8, -17), 50), ('PreenWing', (2, 18), -35), ('LookAround', (-24, -10), 20), ('StretchWingLeg', (-26, 12), -60)):
        a = add(u.SkeletalMeshActor, (*at, 0), (0, 0, yaw))
        a.set_actor_label(f'Sparrow_{name}')
        c = a.skeletal_mesh_component
        c.set_skinned_asset_and_update(mesh)
        c.set_animation_mode(u.AnimationMode.ANIMATION_SINGLE_NODE)
        c.set_editor_property('animation_data', u.SingleAnimationPlayData(anim_to_play=anims[name], saved_looping=True, saved_playing=True))
    # Players get a sphere 160 cm wide by default. Keep it away from the birds and the camera
    add(u.PlayerStart, (2000, 0, 200))
    camera = add(u.CameraActor, (78, -1, 20), (0, -13, 180))
    camera.set_editor_property('auto_activate_for_player', u.AutoReceiveInput.PLAYER0)
    camera.camera_component.set_editor_properties(dict(field_of_view=43.0, constrain_aspect_ratio=False))
    levels.save_current_level()


def main():
    # The older importer leaves the armature node out of the skeleton
    u.SystemLibrary.execute_console_command(None, 'Interchange.FeatureFlags.Import.FBX 0')
    mesh = bird(materials(textures()))
    anims = clips(mesh.skeleton)
    assert sorted(anims) == sorted(RATES), 'clips are missing'
    studio(mesh, anims)
    store.save_directory(BASE, only_if_is_dirty=False, recursive=True)
    log('DONE')


main()
