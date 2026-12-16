# Pierre du hero de l'accueil (components/public-home/HeroDiamond.tsx).
#
# Modélise la taille dans Blender, exporte sa géométrie pour le shader, et
# rend une image de référence en Cycles (réfraction, dispersion) — c'est sur
# elle qu'on règle le rendu temps réel.
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b --python scripts/blender/hero-gem.py -- <dossier> [angles] [samples]
#
#   <dossier>  où écrire gem.json et render_<angle>.png
#   angles     degrés, séparés par des virgules (défaut : 0)
#   samples    échantillons Cycles (défaut : 128) ; 0 = export seul, sans rendu
#
# Puis recopier gem.json dans components/public-home/gem-data.ts.
# Testé avec Blender 5.3.
import bpy, bmesh, json, math, sys
import numpy as np
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else "."
ANGLES = [float(a) for a in argv[1].split(",")] if len(argv) > 1 else [0.0]
SAMPLES = int(argv[2]) if len(argv) > 2 else 128
RES = 640


def ring(n, r, y, phase=0.0):
    return [Vector((math.cos(2 * math.pi * (i + phase) / n) * r, y,
                    math.sin(2 * math.pi * (i + phase) / n) * r)) for i in range(n)]


# ── La taille ──────────────────────────────────────────────────────────────
# Repère Y vers le haut (celui du shader). La silhouette du logo : couronne
# courte, pavillon profond qui file vers la pointe. 16 côtés : de grandes
# facettes, donc des éclats lisibles et du feu (24 et 32 côtés essayés :
# plus fins, plus ternes à la taille du hero).
N = 16
GIRDLE_R, GIRDLE_Y, TIP_Y = 1.25, 0.95, -1.4
points = (
    ring(N, GIRDLE_R, GIRDLE_Y + 0.025)        # rondiste, haut
    + ring(N, GIRDLE_R, GIRDLE_Y - 0.025)      # rondiste, bas
    + ring(N // 2, 0.70, 1.38, 0.5)            # couronne : étoiles
    + ring(N // 2, 0.42, 1.50)                 # table
    + ring(N, 0.80, 0.02, 0.5)                 # pavillon : facettes hautes, décalées
    + [Vector((0, TIP_Y, 0))]                  # pointe
)
# Chaque anneau intermédiaire est un peu HORS du cône droit : l'enveloppe
# convexe le garde et en tire des facettes. Le shader exige une pierre convexe.

bm = bmesh.new()
for p in points:
    bm.verts.new(p)
bmesh.ops.convex_hull(bm, input=bm.verts[:], use_existing_faces=False)
bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.5), verts=bm.verts[:], edges=bm.edges[:])
bm.normal_update()
bm.verts.index_update()

with open(f"{OUT}/gem.json", "w") as fh:
    json.dump({
        "verts": [[round(v.co.x, 4), round(v.co.y, 4), round(v.co.z, 4)] for v in bm.verts],
        "faces": [[v.index for v in f.verts] for f in bm.faces],
    }, fh, separators=(",", ":"))
print(f"gem.json : {len(bm.verts)} sommets, {len(bm.faces)} facettes")

if SAMPLES <= 0:
    raise SystemExit(0)

# ── Le studio ──────────────────────────────────────────────────────────────
# LA MÊME fonction que `env()` dans le shader de HeroDiamond.tsx : la modifier
# ici, c'est la modifier là-bas. Repère du shader : y en haut, spectateur en +z.
def env(x, y, z):
    h = y
    az = np.arctan2(x, z)

    def ss(a, b, t):
        t = np.clip((t - a) / (b - a), 0, 1)
        return t * t * (3 - 2 * t)

    def wrap(a):
        return np.angle(np.exp(1j * a))

    def lobe(a0, h0, wa, wh):
        return np.exp(-(wrap(az - a0) / wa) ** 2 - ((h - h0) / wh) ** 2)

    white = 0.015 + 0.07 * ss(-0.35, 0.9, h)            # fond
    white = white + 5.0 * ss(0.78, 0.9, h)               # boîte à lumière au zénith
    sv = 1 - ss(0.45, 0.6, np.abs(h - 0.05))
    for a0 in (0.85, -0.85, 2.25, -2.25):                # quatre bandes verticales
        white = white + 3.2 * sv * (1 - ss(0.05, 0.09, np.abs(wrap(az - a0))))
    white = white + 0.5 * np.exp(-(h / 0.05) ** 2)       # ligne d'horizon
    c = np.stack([white] * 3, -1)
    c = c + lobe(-2.5, 0.15, 0.45, 0.35)[..., None] * np.array([0.55, 0.40, 1.0]) * 2.0   # améthyste
    c = c + lobe(2.0, -0.15, 0.40, 0.30)[..., None] * np.array([1.0, 0.82, 0.55]) * 1.8   # champagne
    floor = 1 - ss(-0.6, -0.25, h)
    return c * (1 - 0.85 * floor)[..., None]


W, H = 2048, 1024
U, V = np.meshgrid((np.arange(W) + 0.5) / W, (np.arange(H) + 0.5) / H)
phi, th = (U - 0.5) * 2 * np.pi, (V - 0.5) * np.pi
dx, dy, dz = -np.cos(phi) * np.cos(th), np.sin(phi) * np.cos(th), np.sin(th)   # Blender, Z en haut
col = env(dx, dz, -dy)                                                          # → repère du shader
img = bpy.data.images.new("studio", W, H, alpha=False, float_buffer=True)
img.pixels.foreach_set(np.concatenate([col, np.ones((H, W, 1))], -1).astype(np.float32).ravel())

# ── La scène ───────────────────────────────────────────────────────────────
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scene = bpy.context.scene

mesh = bpy.data.meshes.new("gem")
bm.transform(Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1))))   # Y-up → Z-up
bm.to_mesh(mesh)
bm.free()
gem = bpy.data.objects.new("gem", mesh)
scene.collection.objects.link(gem)

mat = bpy.data.materials.new("diamant")
mat.use_nodes = True
bsdf = mat.node_tree.nodes["Principled BSDF"]
bsdf.inputs["Roughness"].default_value = 0.0
bsdf.inputs["IOR"].default_value = 2.417
bsdf.inputs["Transmission Weight"].default_value = 1.0
bsdf.inputs["Transmission Dispersion Abbe Number"].default_value = 55.0
bsdf.inputs["Transmission Dispersion Scale"].default_value = 3.0   # feu exagéré ×3, comme le shader
gem.data.materials.append(mat)

world = bpy.data.worlds.new("studio")
world.use_nodes = True
tex = world.node_tree.nodes.new("ShaderNodeTexEnvironment")
tex.image = img
world.node_tree.links.new(tex.outputs["Color"], world.node_tree.nodes["Background"].inputs["Color"])
scene.world = world

# Même cadrage que le hero : champ 35°, caméra à 5,4, inclinaison 0,12 rad.
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.angle = math.radians(35)
scene.collection.objects.link(cam)
scene.camera = cam
cam.location = (0, -5.4 * math.cos(0.12), 5.4 * math.sin(0.12))
cam.rotation_euler = (math.pi / 2 - 0.12, 0, 0)

scene.render.engine = "CYCLES"
scene.cycles.device = "GPU"
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices:
    d.use = True
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 24
scene.cycles.transmission_bounces = 24
scene.cycles.glossy_bounces = 12
scene.cycles.caustics_reflective = False
scene.cycles.caustics_refractive = False
scene.render.resolution_x = scene.render.resolution_y = RES
scene.render.film_transparent = True
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - High Contrast"

for a in ANGLES:
    gem.rotation_euler = (0, 0, math.radians(a))
    scene.render.filepath = f"{OUT}/render_{int(a):03d}.png"
    bpy.ops.render.render(write_still=True)
    print("rendu :", scene.render.filepath)
