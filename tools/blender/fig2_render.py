# fig2_render.py — Cycles review renders for the mannequin (neutral studio + one dramatic key).
# Used by build_figure2.py (--previews) and by the review scripts; it never touches the model.
import bpy, math, os
from mathutils import Vector

# three.js-equivalent look, kept in one place (the same numbers go into the final report)
LOOK = {
    'body':  dict(color=(0.830, 0.815, 0.780), rough=0.34, metal=0.0, coat=0.45, coat_rough=0.10, sheen=0.0),
    'joint': dict(color=(0.026, 0.028, 0.032), rough=0.52, metal=0.30, coat=0.0, coat_rough=0.3, sheen=0.15),
    'chair_frame':   dict(color=(0.62, 0.63, 0.65), rough=0.20, metal=1.0, coat=0.0, coat_rough=0.1, sheen=0.0),
    'chair_shell':   dict(color=(0.045, 0.045, 0.050), rough=0.40, metal=0.0, coat=0.25, coat_rough=0.3, sheen=0.0),
    'chair_leather': dict(color=(0.095, 0.066, 0.048), rough=0.52, metal=0.0, coat=0.0, coat_rough=0.3, sheen=0.25),
}


def material(name):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    L = LOOK.get(name, LOOK['body'])
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*L['color'], 1.0)
    b.inputs['Roughness'].default_value = L['rough']
    b.inputs['Metallic'].default_value = L['metal']
    for key, val in (('Coat Weight', L['coat']), ('Coat Roughness', L['coat_rough']), ('Sheen Weight', L['sheen'])):
        if key in b.inputs:
            b.inputs[key].default_value = val
    m.diffuse_color = (*L['color'], 1.0)
    m.roughness = L['rough']
    m.metallic = L['metal']
    return m


def use_gpu():
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'METAL'
        prefs.get_devices()
        for d in prefs.devices:
            d.use = (d.type != 'CPU')
        bpy.context.scene.cycles.device = 'GPU'
        print('cycles devices:', [(d.name, d.type, d.use) for d in prefs.devices])
    except Exception as err:      # CPU is fine too, only slower
        print('GPU not used:', err)


def setup(res=1200, samples=64, film_transparent=False):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    use_gpu()
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.02
    sc.cycles.max_bounces = 6
    sc.render.use_persistent_data = True
    sc.render.resolution_x = res
    sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = film_transparent
    sc.render.image_settings.file_format = 'PNG'
    sc.view_settings.view_transform = 'AgX'
    try:
        sc.view_settings.look = 'AgX - Medium High Contrast'
    except Exception:
        pass
    return sc


def _area(name, loc, target, size, power, color=(1, 1, 1), size_y=None, coll=None):
    d = bpy.data.lights.new(name, 'AREA')
    d.shape = 'RECTANGLE'
    d.size = size
    d.size_y = size_y or size
    d.energy = power
    d.color = color
    o = bpy.data.objects.new(name, d)
    (coll or bpy.context.scene.collection).objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return o


def _world(light, color=(1, 1, 1), bg=(0.3, 0.3, 0.3)):
    """Soft light from everywhere (strength `light`), and a plain colour `bg` behind the figure."""
    w = bpy.data.worlds.get('fig2_world') or bpy.data.worlds.new('fig2_world')
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    mix = nt.nodes.new('ShaderNodeMixShader')
    lp = nt.nodes.new('ShaderNodeLightPath')
    a = nt.nodes.new('ShaderNodeBackground')
    b = nt.nodes.new('ShaderNodeBackground')
    a.inputs[0].default_value = (*color, 1)
    a.inputs[1].default_value = light
    b.inputs[0].default_value = (*bg, 1)
    b.inputs[1].default_value = 1.0
    nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs[0])
    nt.links.new(a.outputs[0], mix.inputs[1])
    nt.links.new(b.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs[0])
    bpy.context.scene.world = w


def _clear_rig():
    for o in list(bpy.data.objects):
        if o.name.startswith('rv_'):
            bpy.data.objects.remove(o, do_unlink=True)


def backdrop(color=(0.5, 0.5, 0.5), catcher=True, rough=0.6, spec=0.5):
    """The floor. As a shadow catcher it shows the plain background with the shadows on it,
    so there is no horizon whatever the camera angle."""
    import bmesh
    me = bpy.data.meshes.new('rv_backdrop')
    bm = bmesh.new()
    s = 40.0
    v = [bm.verts.new(p) for p in ((-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0))]
    bm.faces.new(v)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new('rv_backdrop', me)
    bpy.context.scene.collection.objects.link(o)
    m = bpy.data.materials.new('rv_backdrop')
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    if 'Specular IOR Level' in b.inputs:
        b.inputs['Specular IOR Level'].default_value = spec
    me.materials.append(m)
    o.is_shadow_catcher = catcher
    return o


def studio(center=(0, -0.2, 0.75), floor=(0.42, 0.42, 0.43)):
    """Neutral product lighting: a tall soft key from the figure's front-left, a broad low fill
    from its right, a strip of rim light from behind, a little from above."""
    _clear_rig()
    c = Vector(center)
    _world(0.06, (0.9, 0.93, 1.0), bg=(0.115, 0.118, 0.125))
    _area('rv_key', c + Vector((2.3, -2.6, 2.1)), c, 1.5, 230, size_y=2.6)
    _area('rv_fill', c + Vector((-3.0, -2.0, 0.6)), c, 3.2, 26, (0.90, 0.94, 1.0))
    _area('rv_rim', c + Vector((-1.9, 2.6, 1.9)), c, 0.6, 200, size_y=2.6)
    _area('rv_top', c + Vector((0.2, 0.3, 3.2)), c, 2.2, 36)
    backdrop(floor)


def dramatic(center=(0, -0.2, 0.75), floor=(0.03, 0.03, 0.035)):
    """One key from the upper front-left, a cool rim from behind, a dark room with a dull floor."""
    _clear_rig()
    c = Vector(center)
    _world(0.008, (0.6, 0.7, 1.0), bg=(0.004, 0.0045, 0.006))
    _area('rv_key', c + Vector((2.0, -1.4, 2.5)), c, 0.8, 300, (1.0, 0.96, 0.9), size_y=1.4)
    _area('rv_rim', c + Vector((-2.3, 2.2, 1.7)), c, 0.5, 170, (0.70, 0.82, 1.0), size_y=2.2)
    _area('rv_kick', c + Vector((-2.6, -2.2, 0.5)), c, 2.4, 5, (0.8, 0.88, 1.0))
    backdrop(floor, catcher=False, rough=0.85, spec=0.15)


def camera(loc, target, lens=70, name='rv_cam'):
    cam = bpy.data.objects.get(name)
    if cam is None:
        cam = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        bpy.context.scene.collection.objects.link(cam)
    cam.data.lens = lens
    cam.data.sensor_width = 36
    cam.data.clip_start = 0.02
    cam.data.clip_end = 200
    cam.location = loc
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.camera = cam
    return cam


def orbit(target, dist, az_deg, el_deg):
    """Camera position on a sphere round target. az 0 = in front of the figure (-Y),
    positive az = toward the figure's left (+X); el = elevation."""
    az, el = math.radians(az_deg), math.radians(el_deg)
    t = Vector(target)
    return t + Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el))) * dist


def render(path, res=None, samples=None):
    sc = bpy.context.scene
    if res:
        sc.render.resolution_x, sc.render.resolution_y = (res, res) if isinstance(res, int) else res
    if samples:
        sc.cycles.samples = samples
    sc.render.filepath = path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.render.render(write_still=True)


def contact_sheet(paths, out, cols=4, cell=600, labels=None):
    """Tile PNGs into one image with Blender's own image API (no PIL in Blender's Python)."""
    import numpy as np
    rows = (len(paths) + cols - 1) // cols
    sheet = np.zeros((rows * cell, cols * cell, 4), dtype=np.float32)
    sheet[..., 3] = 1.0
    for i, p in enumerate(paths):
        if not os.path.exists(p):
            continue
        im = bpy.data.images.load(p)
        im.scale(cell, cell)
        px = np.array(im.pixels[:], dtype=np.float32).reshape(cell, cell, 4)
        r, c = divmod(i, cols)
        y0 = (rows - 1 - r) * cell
        sheet[y0:y0 + cell, c * cell:(c + 1) * cell] = px
        bpy.data.images.remove(im)
    img = bpy.data.images.new('sheet', cols * cell, rows * cell, alpha=False)
    img.pixels = sheet.ravel().tolist()
    img.filepath_raw = out
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)
