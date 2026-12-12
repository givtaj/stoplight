"""Generate the two transparent signal sprites from the same model with Blender 5, Cycles."""
import math
import sys
import os
import bpy
from mathutils import Vector
from math import cos, sin, tau

args = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.samples = int(args[1])
sc.cycles.use_denoising = True
sc.cycles.max_bounces = 5
sc.render.resolution_x = sc.render.resolution_y = int(args[0])
sc.render.resolution_percentage = 100
sc.render.film_transparent = True
sc.render.image_settings.file_format = 'WEBP'
sc.render.image_settings.color_mode = 'RGBA'
sc.render.image_settings.quality = 90
sc.view_settings.view_transform = 'Standard'
sc.view_settings.look = 'None'
sc.world = bpy.data.worlds.new('Studio')
sc.world.color = (.055, .061, .080)
def material(name, color, metallic=.82, roughness=.24):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Roughness'].default_value = roughness
    return m
rim = material('Polished titanium', (.37, .39, .44), .97, .175)
carbon = material('Graphite', (.035, .042, .055), .84, .26)
black = material('Rubber', (.008, .01, .014), .4, .45)
mirror = material('Silver', (.56, .55, .55), .94, .22)
bulb = material('Light', (.85, .45, .35), .08, .14)
led = material('LEDs', (.8, .26, .2), .16, .15)
band = material('Lens', (.2, .095, .08), .45, .20)

def mesh(name, verts, faces, mat, bevel=0):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, data)
    sc.collection.objects.link(obj)
    data.materials.append(mat)
    if bevel:
        edge = obj.modifiers.new('Chamfer', 'BEVEL')
        edge.width, edge.segments = bevel, 4
        obj.modifiers.new('Normals', 'WEIGHTED_NORMAL')
    return obj

def ring(r, w, y, d, mat, bevel=.002, a=0, b=tau):
    n = max(4, round((b-a)*48))
    whole = b-a == tau
    verts, faces = [], []
    for i in range(n + int(not whole)):
        t = a + (b-a)*i/n
        for radius, depth in [(r-w,y),(r,y),(r,y+d),(r-w,y+d)]:
            verts.append((radius*cos(t), depth, radius*sin(t)))
    for i in range(n):
        k, l = 4*i, 4*((i+1) if not whole else (i+1)%n)
        for j in range(4):
            q = (j+1)%4
            faces.append((k+j,k+q,l+q,l+j))
    if not whole:
        faces.extend([(3,2,1,0),tuple(range(4*n,4*n+4))])
    return mesh('Bezel', verts, faces, mat, bevel)

# Machined shell and inset light guides
ring(.983, .280, -.134, .31, carbon, .028)
ring(1, .034, .128, .06, rim, .011)
ring(.994, .025, .078, .042, led, .008)
ring(.999, .018, -.052, .124, carbon, .008)
ring(.995, .018, -.079, .02, rim)
ring(.998, .040, -.142, .056, black, .006)
ring(1.002, .058, -.166, .034, mirror, .008)
ring(.965, .059, -.183, .052, carbon, .012)
ring(.945, .012, -.187, .015, led)
ring(.913, .083, -.163, .04, black, .006)
ring(.842, .031, -.198, .068, rim, .008)
ring(.826, .010, -.201, .038, mirror)
ring(.812, .020, -.185, .046, band)
ring(.794, .052, -.188, .071, led, .015)
ring(.772, .016, -.19, .024, bulb)
ring(.748, .070, -.169, .291, rim, .018)
ring(.720, .016, -.18, .026, carbon)
ring(.684, .017, -.128, .260, carbon)
for i in range(5):
    ring(.669, .010, -.092+.049*i, .016, led if i%2==0 else rim)
ring(.690, .058, .123, .064, band, .014)
ring(.653, .024, .142, .024, bulb)
for i in range(144):
    a = tau*i/144
    major = i%12==0
    ring(.9, .046 if major else .025 if i%3==0 else .015, -.169, .009, led if major else mirror, 0, a-.003, a+.003)
for i in range(24):
    a = tau*i/24
    ring(1.006, .015, -.036, .088, carbon, .004, a+.012, a+tau/24-.012)
    ring(1.008, .008, -.019, .042, rim, 0, a+.026, a+.030)
    if i%3==0:
        ring(.968, .05, -.195, .031, carbon, .004, a-.016, a+.016)

# Center symbol with physical depth and rounded corners
def symbol(points):
    n = len(points)
    verts = [(x,y,z) for y in [-.12,.06] for x,z in points]
    faces = [list(range(n)), list(reversed(range(n,2*n)))]
    for j in range(n):
        q = (j+1)%n
        faces.append((j,j+n,q+n,q))
    obj = mesh('Signal',verts,faces,bulb,.038)
    obj.data.materials.append(led)
    for p in list(obj.data.polygons)[2:]:
        p.material_index = 1
    return obj

pause = [symbol([(x-.079,-.292),(x+.079,-.292),(x+.079,.292),(x-.079,.292)]) for x in [-.157,.157]]
play = symbol([(-.18,-.335),(.35,0),(-.18,.335)])
def aim(obj, point=(0,0,0)):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add(location=(4.55,-7.2,1.24))
sc.camera = bpy.context.object
sc.camera.data.lens = 142
aim(sc.camera)
def light(loc, power, size, height, color):
    bpy.ops.object.light_add(type='AREA', location=loc)
    ob = bpy.context.object
    aim(ob)
    ob.data.shape = 'RECTANGLE'
    ob.data.energy = power
    ob.data.size, ob.data.size_y, ob.data.color = size, height, color
    return ob.data
light((-2,-3,4), 390, 4, .75, (.95,.93,1))
light((2,2,3), 450, .6, 3.2, (.75,.79,1))
light((-.5,-2,-3), 145, 2, .44, (.82,.85,1))
light((4,-1,-1.7), 170, .7, 2, (1,.81,.76))
side = light((-3,-1,0), 180, 1, 2, (1,.02,.01))
for status in args[2:]:
    red = status == 'held'
    play.hide_render = red
    for bar in pause: bar.hide_render = not red
    tint = (1,.012,.009) if red else (.014,1,.15)
    side.color = tint
    for mat, brightness in [(led,2.4), (bulb,14), (band,.75)]:
        bs = mat.node_tree.nodes.get('Principled BSDF')
        bs.inputs['Base Color'].default_value = (*tint,1)
        glow = ((1,.029,.018) if red else (.026,1,.050)) if mat == bulb else tint
        bs.inputs['Emission Color'].default_value = (*glow,1)
        bs.inputs['Emission Strength'].default_value = brightness
    sc.render.filepath = os.path.abspath('gate-'+status+'.webp')
    bpy.ops.render.render(write_still=True)
