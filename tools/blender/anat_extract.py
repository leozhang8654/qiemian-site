# anat_extract.py — step 1 of the virtual anatomy: read the structures we need out of Z-Anatomy.
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
#       assets-src/third_party/z-anatomy/Startup.blend -P tools/blender/anat_extract.py -- \
#       assets-src/third_party/z-anatomy/extract.npz
#
# Z-Anatomy (CC BY-SA 4.0, itself built on BodyParts3D, CC BY-SA 2.1 JP) is a Blender atlas of
# the human body: closed meshes for bones, muscles, organs and the brain, curves for vessels and
# nerves. Its .blend is read as data only (Blender's --factory-startup leaves its scripts off).
# Every structure is evaluated with its modifiers (mirror, solidify, subdivision, curve bevel),
# triangulated, thinned to a budget per tissue and written to one .npz in Z-Anatomy's own space
# (metres, Z up, facing -Y, standing in the anatomical position). build_anatomy.py takes it from
# there: fitting it into the mannequin and sitting it down.
#
# Tissue classes (the numbers are shared with src/stage/anatomy.js):
#   1 bone  2 cartilage  3 muscle  4 dense connective (tendon, fascia, ligament, meninges)
#   5 grey matter  6 white matter  7 fluid spaces (ventricles)  8 heart  9 lung
#   10 solid organ (liver, spleen, kidney, glands, lymph nodes)  11 hollow organ (gut, airway, bladder)
#   12 artery  13 vein  14 nerve  15 eye and inner ear  16 tooth  17 heart chamber (made by build_anatomy.py)
# Left out on purpose: reproductive organs (the mannequin has no sex, inside or out), hair, skin
# regions, membranes that would wrap whole cavities (pleura, omentum, mesentery), bursae and
# tendon sheaths, the sulcus strips and label helpers of the atlas.
import bpy, bmesh, sys, re, time
import numpy as np

OUT = sys.argv[sys.argv.index('--') + 1]

BONE, CART, MUSCLE, DENSE, GREY, WHITE, FLUID, HEART, LUNG, ORGAN, HOLLOW, ARTERY, VEIN, NERVE, EYE, TOOTH, CHAMBER = range(1, 18)
NAMES = {1: 'bone', 2: 'cartilage', 3: 'muscle', 4: 'dense', 5: 'grey', 6: 'white', 7: 'fluid', 8: 'heart', 9: 'lung',
         10: 'organ', 11: 'hollow', 12: 'artery', 13: 'vein', 14: 'nerve', 15: 'eye', 16: 'tooth', 17: 'chamber'}
# how much of each tissue's triangles to keep (the atlas is far denser than a section needs)
KEEP = {BONE: 0.45, CART: 0.5, MUSCLE: 0.28, DENSE: 0.35, GREY: 0.55, WHITE: 0.35, FLUID: 0.6, HEART: 0.5, LUNG: 0.8,
        ORGAN: 0.7, HOLLOW: 0.6, ARTERY: 0.5, VEIN: 0.5, NERVE: 0.5, EYE: 0.6, TOOTH: 0.6}
MIN_TRIS = 48

has = lambda n, *w: any(s in n for s in w)


REPRO = ('penis', 'penile', 'glans', 'scrot', 'testic', 'testis', 'epididym', 'prostat', 'seminal', 'spermatic', 'urethra',
         'ductus deferens', 'cremaster', 'clitor', 'labia', 'labial', 'vagin', 'uterus', 'uterine', 'ovar', 'bulbospong', 'bulbo-ureth', 'bulbourethral')


def classify(coll, name, otype):
    n = name.lower()
    if any(k in n for k in REPRO):
        return None
    if re.search(r'\.(j|i|g|t|e|o|s)$', name) or re.search(r'\.(o|e)\d*[lr]$', name):
        return None                                        # the atlas's label lines and helpers
    if coll.startswith('1'):
        if has(n, 'tooth', 'incisor', 'canine', 'premolar', 'molar'):
            return TOOTH
        if has(n, 'cartilage', 'costal'):
            return CART
        if has(n, 'cells of ethmoid', 'sinus', 'diploe'):
            return None
        return BONE
    if coll.startswith('3'):
        if has(n, 'disc', 'menisc', 'nucleus pulposus', 'labrum'):
            return CART
        if has(n, 'fat pad', 'frenula', 'synovial'):
            return None
        return DENSE
    if coll.startswith('4'):
        if has(n, 'bursa', 'sheath', 'tarsus', 'fat'):
            return None
        if has(n, 'fascia', 'aponeuro', 'tract', 'retinacul', 'septum', 'linea alba', 'tendon', 'ligament', 'arch', 'ring', 'raphe', 'chiasm'):
            return DENSE
        return MUSCLE
    if coll.startswith('5'):
        if otype == 'CURVE':
            return VEIN if has(n, 'vein', 'sinus', 'venous', 'plexus', 'azygos') else ARTERY
        if has(n, 'atrium', 'ventricle', 'papillary', 'leaflet', 'cusp'):
            return HEART
        if has(n, 'artery', 'trunk'):
            return ARTERY
        if has(n, 'sinus', 'plexus', 'vein'):
            return VEIN
        return None
    if coll.startswith('6'):
        return ORGAN
    if coll.startswith('7'):
        if otype == 'CURVE':
            return NERVE
        if has(n, 'sulcus', 'sulci', 'lat_fis', 'fissure', 'meridian', 'equator', 'axis', 'zonular', 'suspensory', 'choroid',
               'tympanic', 'lacrimal canal', 'nasolacrimal', 'lacrimal sac', 'ampulla', 'segment of eyeball', 'chamber', 'auditory tube'):
            return None
        if has(n, 'dura', 'falx', 'tentorium'):
            return DENSE
        if has(n, 'ventricle', 'aqueduct', 'central canal'):
            return FLUID
        if has(n, 'sclera', 'cornea', 'lens', 'vitreous', 'iris', 'retina', 'cochlea', 'vestibule'):
            return EYE
        if has(n, 'lacrimal gland'):
            return ORGAN
        if has(n, 'nerve', 'ganglion', 'ganglia', 'plexus', 'root of trigeminal'):
            return NERVE
        if has(n, 'white matter', 'commissur', 'corpus callosum', 'fornix', 'tract', 'fascicul', 'peduncle', 'funiculus',
               'pons', 'midbrain', 'medulla', 'optic', 'stria', 'capsule', 'pyramid', 'septum pellucidum', 'habenula'):
            return WHITE
        return GREY                                         # gyri, cerebellar lobules, nuclei, horns of the cord
    if coll.startswith('8'):
        if has(n, 'penis', 'glans', 'corpus ', 'testis', 'epididym', 'prostate', 'seminal', 'urethra', 'ductus deferens',
               'pleura', 'omentum', 'meso', 'taenia', 'mucosa', 'gingiva', 'profile', 'segment of liver', 'peritone'):
            return None
        if has(n, 'lobe of') and has(n, 'lung'):
            return LUNG
        if has(n, 'tongue', 'uvula', 'soft palate'):
            return MUSCLE
        if has(n, 'trachea', 'bronch', 'larynx', 'pharynx', 'oesophag', 'stomach', 'duoden', 'jejun', 'ileum', 'colon', 'caecum',
               'appendix', 'rectum', 'anal canal', 'bladder', 'gallbladder', 'bile duct', 'ureter', 'renal pelvis', 'epiglottis'):
            return HOLLOW
        if has(n, 'liver', 'spleen', 'kidney', 'pancreas', 'suprarenal', 'thyroid', 'parathyroid', 'gland', 'hypophysis', 'pineal'):
            return ORGAN
        return None
    return None


def main():
    t0 = time.time()
    dg = bpy.context.evaluated_depsgraph_get()
    Vs, Fs, meta = [], [], []
    nv = 0
    skipped = {}
    for coll in bpy.context.scene.collection.children:
        if not coll.name[:1] in '1345678':
            continue
        for ob in coll.objects:
            if ob.type not in ('MESH', 'CURVE'):
                continue
            c = classify(coll.name, ob.name, ob.type)
            if c is None:
                skipped[coll.name[:1]] = skipped.get(coll.name[:1], 0) + 1
                continue
            ev = ob.evaluated_get(dg)
            try:
                me = ev.to_mesh()
            except RuntimeError:
                continue
            if me is None or len(me.polygons) < 8:
                ev.to_mesh_clear()
                continue
            bm = bmesh.new()
            bm.from_mesh(me)
            ev.to_mesh_clear()
            bm.transform(ob.matrix_world)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            # weld what the modifiers left open (mirror seams, curve caps), then thin to the budget
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
            tris = len(bm.faces)
            target = max(MIN_TRIS, int(tris * KEEP[c]))
            if tris > target:
                tmp = bpy.data.meshes.new('tmp')
                bm.to_mesh(tmp)
                bm.free()
                o2 = bpy.data.objects.new('tmp', tmp)
                bpy.context.scene.collection.objects.link(o2)
                md = o2.modifiers.new('d', 'DECIMATE')
                md.ratio = target / tris
                md.use_collapse_triangulate = True
                dg2 = bpy.context.evaluated_depsgraph_get()
                e2 = o2.evaluated_get(dg2)
                m2 = e2.to_mesh()
                bm = bmesh.new()
                bm.from_mesh(m2)
                e2.to_mesh_clear()
                bpy.data.objects.remove(o2)
                bpy.data.meshes.remove(tmp)
                bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.verts.ensure_lookup_table()
            V = np.array([v.co[:] for v in bm.verts], dtype=np.float32)
            F = np.array([[v.index for v in f.verts] for f in bm.faces], dtype=np.int32)
            # boundary edges left open (thin sheets that were never closed) are noted; the web side
            # counts crossings, so an open sheet only spoils its own pixels
            nb = sum(1 for e in bm.edges if e.is_boundary)
            bm.free()
            if len(F) == 0:
                continue
            Vs.append(V)
            Fs.append(F + nv)
            meta.append((ob.name, c, nv, len(V), len(F), nb, coll.name[:1], ob.type))
            nv += len(V)
    V = np.concatenate(Vs)
    F = np.concatenate(Fs)
    names = np.array([m[0] for m in meta])
    info = np.array([m[1:6] for m in meta], dtype=np.int64)        # class, v0, nv, nf, open edges
    np.savez_compressed(OUT, V=V, F=F, names=names, info=info, kind=np.array([m[7] for m in meta]))
    print(f'[anat] {len(meta)} structures, {len(V)} vertices, {len(F)} triangles, in {time.time() - t0:.0f} s; skipped {skipped}')
    for c in sorted(NAMES):
        m = [x for x in meta if x[1] == c]
        print(f'[anat]   {NAMES[c]:9s} {len(m):4d} structures {sum(x[4] for x in m):8d} tris, {sum(1 for x in m if x[5]):3d} not closed')


if __name__ == "__main__":
    main()
