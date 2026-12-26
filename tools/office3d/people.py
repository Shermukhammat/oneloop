"""The office people: one skeleton, soft body parts and wardrobe, all from signed distances.

Region numbers travel in the vertex colour's green channel, so the page paints a person's skin,
hair and clothes itself; red holds ambient occlusion.
"""

import numpy as np

import sdf
from sdf import box, capsule, chain, clip, cut, ellipsoid, join, plane, ring, smooth

SKIN, HAIR, TOP, TRIM, LEGS, SHOE, SOLE, INK, WHITE, LIPS, GEAR, GEAR2 = range(12)

# ---- skeleton (rest pose: standing, arms 40 degrees away from the body, facing -Y) ----

ARM = np.array([0.6428, 0.0, -0.7660])
PALM = np.array([-0.7660, 0.0, -0.6428])
THUMB = np.array([0.0, -1.0, 0.0])
UPPER, FORE, HAND = 0.235, 0.215, 0.12
THIGH, SHIN = 0.335, 0.345


def _side(s):
    m = np.array([s, 1.0, 1.0])
    shoulder = np.array([0.142, 0.004, 1.158])
    elbow = shoulder + ARM * UPPER
    wrist = elbow + ARM * FORE
    knuckle = wrist + ARM * 0.066
    hip = np.array([0.082, 0.0, 0.775])
    knee = np.array([0.086, -0.012, 0.775 - THIGH])
    ankle = np.array([0.088, 0.008, 0.775 - THIGH - SHIN])
    ball = np.array([0.092, -0.095, 0.028])
    return {
        "shoulder": (np.array([0.035, 0.004, 1.150]) * m, shoulder * m, "chest"),
        "upperarm": (shoulder * m, elbow * m, "shoulder"),
        "forearm": (elbow * m, wrist * m, "upperarm"),
        "hand": (wrist * m, knuckle * m, "forearm"),
        "fingers": (knuckle * m, (wrist + ARM * HAND) * m, "hand"),
        "thigh": (hip * m, knee * m, "hips"),
        "shin": (knee * m, ankle * m, "thigh"),
        "foot": (ankle * m, ball * m, "shin"),
        "toes": (ball * m, (ball + np.array([0.0, -0.05, -0.004])) * m, "foot"),
    }


def skeleton():
    """name -> (head, tail, parent), parents first."""
    bones = {
        "root": (np.zeros(3), np.array([0, 0, 0.12]), None),
        "hips": (np.array([0, 0, 0.80]), np.array([0, 0, 0.88]), "root"),
        "spine": (np.array([0, 0, 0.88]), np.array([0, 0, 1.01]), "hips"),
        "chest": (np.array([0, 0, 1.01]), np.array([0, 0.006, 1.195]), "spine"),
        "neck": (np.array([0, 0.006, 1.195]), np.array([0, 0.0, 1.275]), "chest"),
        "head": (np.array([0, 0.0, 1.275]), np.array([0, 0.0, 1.62]), "neck"),
        "eyes": (np.array([0, -0.13, 1.432]), np.array([0, -0.17, 1.432]), "head"),
        "brows": (np.array([0, -0.13, 1.482]), np.array([0, -0.17, 1.482]), "head"),
        "mouth": (np.array([0, -0.13, 1.352]), np.array([0, -0.17, 1.352]), "head"),
    }
    for tag, s in (("L", 1.0), ("R", -1.0)):
        for name, (a, b, parent) in _side(s).items():
            own = name not in ("shoulder", "thigh")
            bones[f"{name}.{tag}"] = (a, b, f"{parent}.{tag}" if own else parent)
    return bones


BONES = skeleton()
JOINT = {name: bone[0] for name, bone in BONES.items()}


def mirrored(f):
    """A shape made for the left side, on both sides."""

    def both(p):
        q = p.copy()
        q[:, 0] = np.abs(q[:, 0])
        return f(q)

    return both


def tube(p, a, b, ra, rb, k=0.004):
    """A round tube with flat ends."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    n = (b - a) / np.linalg.norm(b - a)
    side = capsule(p, a - n * 0.05, b + n * 0.05, ra, rb)
    return clip(side, np.maximum(plane(p, b, n), plane(p, a, -n)), k)


# ---- body ----


def head(p):
    d = join(
        ellipsoid(p, (0, 0.012, 1.468), (0.148, 0.158, 0.160)),
        ellipsoid(p, (0, -0.022, 1.385), (0.114, 0.121, 0.108)),
        0.07,
    )
    return d


def ears(p):
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0])
    ear = ellipsoid(q, (0.150, 0.018, 1.418), (0.020, 0.031, 0.040))
    return cut(ear, ellipsoid(q, (0.170, 0.004, 1.418), (0.012, 0.018, 0.024)), 0.01)


def face(p):
    d = join(head(p), ears(p), 0.012)
    d = join(d, ellipsoid(p, (0, -0.146, 1.394), (0.019, 0.020, 0.021)), 0.018)
    return join(d, capsule(p, (0, 0.012, 1.14), (0, 0.004, 1.33), 0.052, 0.050), 0.03)


def front(x, z, f=None):
    """The point and direction of the face's surface at (x, z)."""
    f = f or head
    y = np.linspace(-0.3, 0.0, 1501)
    d = f(np.stack([np.full_like(y, x), y, np.full_like(y, z)], 1))
    p = np.array([[x, y[np.argmax(d < 0)], z]])
    return p[0], sdf.normals(f, p)[0]


def _frame(n):
    right = np.cross(n, [0, 0, 1.0])
    right /= np.linalg.norm(right)
    return np.array([right, np.cross(right, n), n])


EYE_X, EYE_Z = 0.054, 1.426


def eyes(p):
    c, n = front(EYE_X, EYE_Z)
    axes = _frame(n)
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0])
    q = (q - c) @ axes.T
    return ellipsoid(q, (0, 0, 0.0), (0.0145, 0.0225, 0.0075))


def glints(p):
    out = None
    for s in (1, -1):
        c, n = front(s * EYE_X, EYE_Z)
        q = (p - c - n * 0.0062) @ _frame(n).T
        d = ellipsoid(q, (0.0045, 0.0085, 0), (0.0042, 0.0050, 0.0024))
        out = d if out is None else np.minimum(out, d)
    return out


def brows(p):
    pts = []
    for x, z in ((0.030, 1.4745), (0.055, 1.4805), (0.082, 1.4735)):
        c, n = front(x, z)
        pts.append(c + n * 0.002)
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0])
    return chain(q, pts, (0.0052, 0.0062, 0.0040))


def smile(p):
    pts = []
    for x, z in ((-0.030, 1.3525), (-0.016, 1.3465), (0.0, 1.3445), (0.016, 1.3465), (0.030, 1.3525)):
        c, n = front(x, z)
        pts.append(c + n * 0.0005)
    return chain(p, pts, (0.0034, 0.0044, 0.0048, 0.0044, 0.0034))


def _hand(q):
    """The left hand in its own axes: along the fingers, towards the thumb, out of the palm."""
    d = box(q, (0.036, 0.0, 0.0), (0.036, 0.034, 0.0135), 0.0125)
    d = join(d, capsule(q, (-0.02, 0, 0), (0.02, 0, 0), 0.027, 0.026), 0.02)
    for i, (y, n) in enumerate(((0.0245, 0.046), (0.0083, 0.053), (-0.0083, 0.049), (-0.0245, 0.038))):
        a = (0.064, y, 0.0)
        b = (0.064 + n * 0.55, y * 1.06, 0.004)
        c = (0.064 + n, y * 1.06, 0.014)
        d = join(d, chain(q, (a, b, c), (0.0098, 0.0094, 0.0082)), 0.0045)
    thumb = chain(q, ((0.012, 0.022, 0.004), (0.036, 0.047, 0.010), (0.060, 0.056, 0.016)), (0.014, 0.0118, 0.0098))
    return join(d, thumb, 0.012)


def hands(p):
    wrist = JOINT["hand.L"]
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0])
    local = (q - wrist) @ np.array([ARM, THUMB, PALM]).T
    return _hand(local)


def arms(r0=0.0405, r1=0.034, r2=0.0275):
    a, b, c = JOINT["upperarm.L"], JOINT["forearm.L"], JOINT["hand.L"]
    return mirrored(lambda p: chain(p, (a, b, c), (r0, r1, r2)))


def bare_arms(p):
    return join(arms()(p), hands(p), 0.012)


def arms_from(start):
    """The bare arms without the first metres, which clothes hide anyway."""
    cut_at = JOINT["upperarm.L"] + ARM * start

    def f(p):
        q = p.copy()
        q[:, 0] = np.abs(q[:, 0])
        return clip(bare_arms(p), plane(q, cut_at, -ARM), 0.003)

    return f


def torso(grow=0.0, waist=0.0):
    def f(p):
        d = join(
            ellipsoid(p, (0, 0.0, 1.070), (0.146 + grow, 0.095 + grow, 0.150 + grow)),
            ellipsoid(p, (0, -0.003, 0.905), (0.129 + grow - waist, 0.093 + grow, 0.150 + grow)),
            0.09,
        )
        d = join(d, ellipsoid(p, (0, 0.008, 0.785), (0.149 + grow, 0.106 + grow, 0.125)), 0.05)
        q = p.copy()
        q[:, 0] = np.abs(q[:, 0])
        yoke = capsule(q, (0.0, 0.008, 1.146), (0.133, 0.004, 1.146), 0.050 + grow, 0.049 + grow)
        return join(d, yoke, 0.05)

    return f


def sleeves(grow, to=1.0, flare=0.0):
    """Sleeves along the arm; to = 1 reaches the wrist, 0.5 the elbow."""
    a, b, c = JOINT["upperarm.L"], JOINT["forearm.L"], JOINT["hand.L"]
    end = a + ARM * (UPPER + FORE) * to

    def f(p):
        d = chain(p, (a, b, c), (0.0440 + grow, 0.0375 + grow + flare, 0.0315 + grow + flare))
        return clip(d, plane(p, end, ARM), 0.006)

    return mirrored(f)


def legs(p):
    hip, knee, ankle = JOINT["thigh.L"], JOINT["shin.L"], JOINT["foot.L"]

    def one(q):
        d = chain(q, (hip + (0.0, 0.004, 0.0), knee, ankle + (0, 0, -0.03)), (0.0735, 0.0580, 0.0505))
        return clip(d, plane(q, (0, 0, 0.076), (0, 0, -1)), 0.008)

    seat = join(
        ellipsoid(p, (0, 0.004, 0.805), (0.134, 0.094, 0.095)),
        mirrored(lambda q: ellipsoid(q, (0.060, 0.034, 0.762), (0.070, 0.064, 0.072)))(p),
        0.04,
    )
    return join(seat, mirrored(one)(p), 0.03)


def shoes(p):
    def one(q):
        d = join(
            ellipsoid(q, (0.091, -0.078, 0.036), (0.0440, 0.078, 0.040)),
            ellipsoid(q, (0.088, 0.008, 0.054), (0.0415, 0.052, 0.056)),
            0.045,
        )
        return clip(d, plane(q, (0, 0, 0.016), (0, 0, -1)), 0.004)

    return mirrored(one)(p)


def soles(p):
    def one(q):
        flat = np.stack([(q[:, 0] - 0.090), (q[:, 1] + 0.048)], 1)
        narrow = 0.0475 - 0.0065 * smooth(-0.02, 0.07, q[:, 1])
        d = np.sqrt((flat[:, 0] / narrow) ** 2 + np.abs(flat[:, 1] / 0.108) ** 2.6) - 1
        d = d * 0.045
        return clip(d, np.abs(q[:, 2] - 0.012) - 0.012, 0.007)

    return mirrored(one)(p)


# ---- wardrobe ----


def hem(p, z, k=0.007):
    return plane(p, (0, 0, z), (0, 0, -1))


def neckline(p, r=0.066, z=1.205, y=0.004):
    return ellipsoid(p, (0, y, z + 0.030), (r, r * 0.98, 0.052))


def tee(p):
    d = join(torso(0.012)(p), sleeves(0.011, 0.46, 0.010)(p), 0.045)
    d = clip(d, hem(p, 0.772), 0.009)
    return cut(d, neckline(p, 0.064, 1.196), 0.006)


def tee_trim(p):
    return ring(p, (0, 0.002, 1.2045), (0, 0.14, 1), 0.0605, 0.0085)


def _hood(p):
    """A hood lying on the back, open around the neck."""
    collar = ring(p, (0, 0.022, 1.226), (0, 0.42, 1), 0.083, 0.024, (1.10, 1.0))
    bag = join(
        ellipsoid(p, (0, 0.120, 1.160), (0.128, 0.050, 0.092)),
        ellipsoid(p, (0, 0.096, 1.218), (0.108, 0.054, 0.044)),
        0.05,
    )
    d = join(collar, bag, 0.030)
    return cut(d, capsule(p, (0, 0.012, 1.15), (0, -0.004, 1.36), 0.059, 0.066), 0.010)


def hoodie(p):
    d = join(torso(0.021)(p), sleeves(0.013, 0.90, 0.008)(p), 0.055)
    d = clip(d, hem(p, 0.790), 0.008)
    d = cut(d, neckline(p, 0.060, 1.205), 0.008)
    pocket = clip(torso(0.0285)(p), box(p, (0, -0.10, 0.880), (0.088, 0.10, 0.050), 0.020), 0.006)
    d = join(d, pocket, 0.004)
    return np.minimum(d, _hood(p))


def hoodie_trim(p):
    band = clip(torso(0.0195)(p), np.abs(p[:, 2] - 0.776) - 0.018, 0.006)
    c = JOINT["hand.L"]
    cuff = mirrored(lambda q: tube(q, c - ARM * 0.050, c - ARM * 0.004, 0.0430, 0.0395))(p)

    def cord(q):
        pts = []
        for x, z in ((0.027, 1.196), (0.034, 1.140), (0.033, 1.066)):
            pts.append(_on(torso(0.024), x, z))
        return np.minimum(chain(q, pts, (0.0044, 0.0044, 0.0044)), capsule(q, pts[-1], pts[-1] - (0, 0, 0.012), 0.0062))

    return np.minimum(np.minimum(band, cuff), mirrored(cord)(p))


def _on(f, x, z):
    """The point on the front of a garment at (x, z)."""
    y = np.linspace(-0.25, 0.05, 1201)
    d = f(np.stack([np.full_like(y, x), y, np.full_like(y, z)], 1))
    return np.array([x, y[np.argmax(d < 0)], z])


def shirt(p):
    d = join(torso(0.014)(p), sleeves(0.008, 0.88, 0.006)(p), 0.045)
    d = clip(d, hem(p, 0.768), 0.009)
    d = cut(d, neckline(p, 0.058, 1.200), 0.006)
    placket = clip(torso(0.0185)(p), box(p, (0, -0.12, 0.98), (0.0135, 0.08, 0.30), 0.004), 0.003)
    placket = cut(clip(placket, hem(p, 0.770), 0.003), neckline(p, 0.050, 1.200), 0.004)
    return np.minimum(d, placket)


def shirt_trim(p):
    outer = capsule(p, (0, 0.010, 1.170), (0, 0.004, 1.252), 0.0710, 0.0610)
    inner = capsule(p, (0, 0.008, 1.150), (0, 0.002, 1.300), 0.0600, 0.0545)
    lean = 0.35 * (p[:, 1] - 0.06)
    band = cut(clip(outer, np.maximum(p[:, 2] - 1.243 - lean * 0.5, 1.185 - p[:, 2]), 0.005), inner, 0.003)

    def flap(q):
        """One side of the collar: a leaf that starts at the neck and lies on the chest."""
        t = np.clip((q[:, 0] - 0.004) / 0.078, 0, 1)
        leaf = np.maximum(np.maximum(0.006 - q[:, 0] - 0.10 * (q[:, 2] - 1.20), q[:, 0] - 0.080), q[:, 1] - 0.020)
        low = 1.166 + 0.052 * smooth(0.12, 1.0, t)
        leaf = np.maximum(leaf, low - q[:, 2])
        shell = np.minimum(torso(0.0215)(q), outer_collar(q))
        return clip(shell, np.maximum(leaf, q[:, 2] - 1.232), 0.004)

    def outer_collar(q):
        return capsule(q, (0, 0.010, 1.165), (0, 0.004, 1.250), 0.0790, 0.0650)

    flaps = cut(mirrored(flap)(p), inner, 0.003)
    c = JOINT["hand.L"]
    cuff = mirrored(lambda q: tube(q, c - ARM * 0.056, c - ARM * 0.006, 0.0425, 0.0400))(p)
    return np.minimum(np.minimum(band, flaps), cuff)


def _opening(p, half=0.052, bottom=0.900):
    """The V of an open jacket."""
    x = np.abs(p[:, 0])
    t = np.clip((p[:, 2] - bottom) / (1.200 - bottom), -1, 1)
    return np.maximum((x - half * t) * 0.97, p[:, 1] + 0.02)


def blazer(p):
    d = join(torso(0.020)(p), sleeves(0.013, 0.90, 0.004)(p), 0.040)
    skirt = ellipsoid(p, (0, 0.008, 0.780), (0.172, 0.126, 0.180))
    d = clip(join(d, skirt, 0.03), hem(p, 0.712), 0.010)
    d = cut(d, neckline(p, 0.060, 1.202), 0.006)
    vent = np.maximum(np.abs(p[:, 0]) - 0.010 - 0.16 * np.maximum(0.80 - p[:, 2], 0), np.maximum(p[:, 2] - 0.86, p[:, 1] + 0.02))
    return cut(cut(d, _opening(p), 0.006), vent, 0.006)


def blazer_trim(p):
    """The shirt inside the jacket and at its cuffs."""
    d = clip(torso(0.0115)(p), hem(p, 0.770), 0.008)
    d = cut(d, neckline(p, 0.058, 1.202), 0.006)
    d = np.maximum(d, p[:, 1] + 0.030)  # only the front shows, and the back would poke through the jacket
    collar = ring(p, (0, 0.004, 1.207), (0, 0.12, 1), 0.0600, 0.0090)
    c = JOINT["hand.L"]
    cuff = mirrored(lambda q: tube(q, c - ARM * 0.060, c - ARM * 0.010, 0.0385, 0.0370))(p)
    return np.minimum(np.minimum(d, collar), cuff)


def lapels(p):
    def one(q):
        t = np.clip((q[:, 2] - 0.900) / 0.30, 0, 1)
        edge = 0.052 * t
        wide = 0.010 + 0.034 * np.sin(np.pi * np.clip(t * 1.02, 0, 1) ** 1.25) ** 0.75
        notch = np.maximum(np.abs(q[:, 2] - 1.118 - 0.5 * (q[:, 0] - 0.07)) - 0.005, 0.074 - q[:, 0])
        band = np.maximum(edge - q[:, 0], q[:, 0] - edge - wide)
        band = np.maximum(np.maximum(band, -notch), np.maximum(0.906 - q[:, 2], q[:, 1] - 0.01))
        return clip(torso(0.0265)(q), band, 0.004)

    outer = capsule(p, (0, 0.014, 1.160), (0, 0.006, 1.232), 0.0880, 0.0730)
    inner = capsule(p, (0, 0.010, 1.140), (0, 0.002, 1.300), 0.0660, 0.0610)
    collar = clip(outer, np.maximum(np.maximum(p[:, 2] - 1.226, 1.170 - p[:, 2]), -p[:, 1] - 0.036), 0.006)
    return np.minimum(mirrored(one)(p), cut(collar, inner, 0.004))


# ---- hair and things worn on the head ----


def scalp(p, grow, back=0.0):
    return join(
        ellipsoid(p, (0, 0.016 + back, 1.474), (0.150 + grow, 0.160 + grow, 0.158 + grow)),
        ellipsoid(p, (0, 0.040 + back, 1.400), (0.128 + grow, 0.110 + grow, 0.100 + grow)),
        0.05,
    )


def hairline(p, forehead=1.538, temple=0.052, nape=1.318, ear=1.446):
    """What stays free of hair: the face, the ears and the neck."""
    x = np.abs(p[:, 0])
    line = forehead - 0.055 * smooth(0.055, 0.125, x) + 0.010 * smooth(0.030, 0.075, x)
    open_face = -join(-(p[:, 2] - line), -(p[:, 1] + temple + 0.10 * np.maximum(1.43 - p[:, 2], 0)), 0.02)
    round_ear = -join(-(p[:, 2] - ear), -np.maximum(p[:, 1] - 0.050, 0.100 - x), 0.02)
    below = p[:, 2] - nape - 0.9 * np.maximum(0.055 - p[:, 1], 0) - 0.85 * np.maximum(x - 0.055, 0)
    return np.minimum(np.minimum(open_face, round_ear), below)


def _sides(p, grow=0.008):
    """Short sides and back that run down to the neck."""
    d = join(scalp(p, grow), ellipsoid(p, (0, 0.046, 1.352), (0.086, 0.056, 0.070)), 0.04)
    return cut(d, hairline(p), 0.008)


def hair_crop(p):
    return _sides(p, 0.0085)


def hair_short(p):
    d = join(_sides(p), ellipsoid(p, (0, 0.012, 1.592), (0.128, 0.136, 0.060)), 0.05)
    d = cut(d, hairline(p, 1.546, 0.030, 1.30, 1.40), 0.010)
    for i, x in enumerate((-0.088, -0.052, -0.014, 0.026, 0.064, 0.096)):
        lean = 0.016 + 0.010 * np.sin(i * 1.9)
        y = -0.128 + 3.2 * x * x
        lock = chain(
            p,
            ((x, y + 0.018, 1.556), (x + lean, y + 0.004, 1.604), (x + lean * 1.8, y + 0.056, 1.654), (x + lean * 1.6, y + 0.125, 1.648)),
            (0.017, 0.027, 0.026, 0.018),
        )
        d = join(d, lock, 0.011)
    return d


def hair_side(p):
    d = join(_sides(p), ellipsoid(p, (-0.006, 0.014, 1.588), (0.130, 0.138, 0.060)), 0.05)
    d = cut(d, hairline(p, 1.548, 0.030, 1.30, 1.40), 0.010)
    for i, y in enumerate((-0.112, -0.072, -0.028, 0.018, 0.064, 0.104)):
        dip = 0.030 * max(0.0, 1 - i / 1.6)
        lock = chain(
            p,
            (
                (0.074, y + 0.012, 1.602 - 0.9 * y * y),
                (0.026, y - 0.006 - dip * 0.4, 1.646 - 1.6 * y * y),
                (-0.046, y - 0.010 - dip * 0.5, 1.640 - 1.8 * y * y - dip * 0.35),
                (-0.108, y + 0.004, 1.594 - 1.2 * y * y - dip),
                (-0.137, y + 0.026, 1.540 - dip * 0.6),
            ),
            (0.018, 0.027, 0.028, 0.024, 0.012),
        )
        d = join(d, lock, 0.010)
    return d


def hair_curly(p):
    d = _sides(p, 0.014)
    golden = np.pi * (3 - np.sqrt(5))
    n = 74
    for i in range(n):
        z = 1 - 1.18 * (i + 0.5) / n
        r = np.sqrt(max(0.0, 1 - z * z))
        a = golden * i
        x, y = r * np.cos(a), r * np.sin(a)
        c = np.array([0.150 * x, 0.012 + 0.158 * y, 1.486 + 0.146 * z])
        if (c[1] < -0.075 and c[2] < 1.535) or (abs(c[0]) > 0.10 and c[1] < 0.05 and c[2] < 1.455):
            continue
        size = 0.034 + 0.008 * np.sin(i * 2.4)
        d = join(d, length_to(p, c) - size, 0.012)
    return d


def length_to(p, c):
    return sdf.length(p - np.asarray(c))


def _curtain(p, inner=1.0):
    """The face kept open under longer hair."""
    q = p - np.array([0, -0.20, 1.418])
    r = np.array([0.108 * inner, 0.165, 0.128])
    k0, k1 = sdf.length(q / r), sdf.length(q / (r * r))
    return k0 * (k0 - 1) / np.maximum(k1, 1e-6)


def hair_bob(p):
    d = join(scalp(p, 0.026), ellipsoid(p, (0, 0.026, 1.395), (0.176, 0.142, 0.135)), 0.05)
    d = cut(d, plane(p, (0, 0, 1.298), (0, 0.12, 1)), 0.022)
    d = cut(d, _curtain(p), 0.022)
    fringe = chain(p, ((0.100, -0.108, 1.552), (0.020, -0.140, 1.578), (-0.080, -0.124, 1.538), (-0.134, -0.070, 1.470)), (0.022, 0.030, 0.028, 0.018))
    neck = capsule(p, (0, -0.03, 1.15), (0, -0.03, 1.34), 0.070)
    return cut(join(d, fringe, 0.028), neck, 0.012)


def hair_long(p):
    d = join(scalp(p, 0.024), ellipsoid(p, (0, 0.034, 1.400), (0.170, 0.136, 0.150)), 0.05)
    q = p * np.array([0.50, 1.0, 1.0])
    fall = chain(q, ((0, 0.072, 1.420), (0, 0.112, 1.260), (0, 0.128, 1.120), (0, 0.122, 1.030)), (0.078, 0.054, 0.042, 0.022))
    for x in (-0.085, -0.03, 0.03, 0.085):
        lock = chain(p, ((x, 0.120, 1.400), (x * 1.12, 0.160, 1.260), (x * 1.0, 0.166, 1.110), (x * 0.8, 0.146, 1.012)), (0.040, 0.034, 0.030, 0.012))
        fall = join(fall, lock, 0.016)
    d = join(d, fall, 0.045)
    d = cut(d, _curtain(p), 0.022)
    fringe = chain(p, ((-0.100, -0.104, 1.560), (-0.020, -0.138, 1.584), (0.080, -0.122, 1.545), (0.140, -0.066, 1.470)), (0.022, 0.028, 0.028, 0.018))
    neck = capsule(p, (0, -0.045, 1.08), (0, -0.040, 1.34), 0.082)
    return cut(join(d, fringe, 0.028), neck, 0.014)


def _tied(p):
    """Hair pulled back tight."""
    d = join(scalp(p, 0.015), ellipsoid(p, (0, 0.046, 1.352), (0.084, 0.054, 0.064)), 0.04)
    return cut(d, hairline(p, 1.546, 0.066, 1.330, 1.446), 0.012)


def hair_bun(p):
    d = _tied(p)
    bun = ellipsoid(p, (0, 0.098, 1.640), (0.068, 0.064, 0.060))
    swirl = ring(p, (0, 0.104, 1.652), (0, 0.45, 0.89), 0.034, 0.016)
    tie = ring(p, (0, 0.074, 1.606), (0, 0.55, 0.83), 0.034, 0.012)
    bun = join(bun, swirl, 0.008)
    return join(join(d, tie, 0.012), bun, 0.012)


def hair_pony(p):
    d = _tied(p)
    tail = chain(p, ((0, 0.165, 1.555), (0, 0.236, 1.510), (0, 0.254, 1.400), (0.010, 0.232, 1.262)), (0.026, 0.048, 0.044, 0.012))
    fringe = chain(p, ((0.092, -0.104, 1.560), (0.010, -0.137, 1.586), (-0.084, -0.118, 1.546), (-0.132, -0.066, 1.480)), (0.018, 0.026, 0.020, 0.010))
    return join(join(d, tail, 0.018), fringe, 0.020)


def headscarf(p):
    d = join(scalp(p, 0.026), ellipsoid(p, (0, 0.020, 1.375), (0.156, 0.144, 0.140)), 0.05)
    drape = join(
        capsule(p, (0, 0.010, 1.215), (0, 0.000, 1.330), 0.106, 0.118),
        ellipsoid(p, (0, 0.002, 1.150), (0.176, 0.124, 0.074)),
        0.07,
    )
    d = join(d, drape, 0.05)
    q = p - np.array([0, -0.190, 1.424])
    r = np.array([0.106, 0.165, 0.127])
    k0, k1 = sdf.length(q / r), sdf.length(q / (r * r))
    d = cut(d, k0 * (k0 - 1) / np.maximum(k1, 1e-6), 0.016)
    for a, b, w in (
        ((0.118, -0.050, 1.318), (-0.020, -0.128, 1.246), 0.017),
        ((0.128, -0.036, 1.268), (-0.010, -0.128, 1.196), 0.016),
        ((-0.120, -0.040, 1.300), (0.030, -0.126, 1.222), 0.013),
    ):
        m = (np.asarray(a) + np.asarray(b)) / 2 + np.array([0.0, -0.030, -0.006])
        d = join(d, chain(p, (a, m, b), (w * 0.6, w, w * 0.7)), 0.020)
    return d


def beard(p):
    d = join(ellipsoid(p, (0, -0.030, 1.366), (0.118, 0.122, 0.098)), ellipsoid(p, (0, -0.080, 1.315), (0.074, 0.070, 0.052)), 0.04)
    free = np.minimum(p[:, 2] - 1.372 - 0.55 * np.maximum(np.abs(p[:, 0]) - 0.055, 0), 0.02 - p[:, 1])
    d = clip(d, np.maximum(p[:, 2] - 1.376 - 0.95 * np.maximum(np.abs(p[:, 0]) - 0.052, 0), p[:, 1] - 0.012), 0.012)
    lips = ellipsoid(p, (0, -0.150, 1.3475), (0.036, 0.040, 0.0125))
    d = cut(d, lips, 0.008)
    lip = mirrored(lambda q: capsule(q, (0.004, -0.139, 1.3655), (0.040, -0.126, 1.3585), 0.0088, 0.0070))(p)
    return join(d, lip, 0.010)


def doppi(p):
    """A do'ppi: the four-sided Uzbek cap."""
    q = p - np.array([0, 0.018, 1.572])
    tilt = np.array([[1, 0, 0], [0, 0.985, -0.17], [0, 0.17, 0.985]])
    q = q @ tilt.T
    taper = 1.0 - 0.9 * np.clip(q[:, 2], -0.05, 0.09)
    s = np.stack([q[:, 0] / taper, q[:, 1] / taper], 1)
    side = (np.abs(s[:, 0]) ** 3.4 + np.abs(s[:, 1]) ** 3.4) ** (1 / 3.4) - 0.146
    crown = q[:, 2] - 0.062 + 0.9 * (np.abs(s[:, 0] * s[:, 1]) ** 0.5) * 0.10
    d = sdf_max(side * 0.92, sdf_max(crown * 0.9, -q[:, 2] - 0.046, 0.006), 0.014)
    return d


def sdf_max(a, b, k):
    return -join(-a, -b, k)


def doppi_trim(p):
    """Its white embroidery: a band and one almond on every side."""
    q = p - np.array([0, 0.018, 1.572])
    tilt = np.array([[1, 0, 0], [0, 0.985, -0.17], [0, 0.17, 0.985]])
    q = q @ tilt.T
    shell = doppi(p) - 0.0022
    band = np.abs(q[:, 2] + 0.036) - 0.0035
    out = clip(shell, band, 0.0015)
    for a in range(4):
        c, s = np.cos(a * np.pi / 2), np.sin(a * np.pi / 2)
        u = c * q[:, 0] + s * q[:, 1]
        w = -s * q[:, 0] + c * q[:, 1]
        almond = np.sqrt((u / 0.030) ** 2 + ((q[:, 2] - 0.006) / 0.021) ** 2) - 1
        hole = np.sqrt((u / 0.018) ** 2 + ((q[:, 2] - 0.006) / 0.011) ** 2) - 1
        mark = np.maximum(np.maximum(almond * 0.02, -hole * 0.012), -w + 0.03)
        dot = np.maximum(np.sqrt(u * u + (q[:, 2] - 0.006) ** 2) - 0.0055, -w + 0.03)
        out = np.minimum(out, clip(shell, np.minimum(mark, dot), 0.0015))
    return out


def glasses(p):
    def one(q):
        c, n = front(EYE_X, EYE_Z)
        axes = _frame(n)
        c = c + n * 0.021
        local = (q - c) @ axes.T
        side = (np.abs(local[:, 0] / 0.036) ** 2.7 + np.abs(local[:, 1] / 0.031) ** 2.7) ** (1 / 2.7) - 1
        rim = np.sqrt((side * 0.032) ** 2 + local[:, 2] ** 2) - 0.0036
        edge = c + axes[0] * (0.036 if axes[0][0] > 0 else -0.036) + axes[1] * 0.006
        arm = chain(q, (edge, (0.142, -0.050, 1.436), (0.156, 0.030, 1.432)), (0.0036, 0.0036, 0.0036))
        bridge = capsule(q, (0.0, c[1] - 0.004, 1.436), (0.022, c[1] - 0.001, 1.436), 0.0034)
        return np.minimum(np.minimum(rim, arm), bridge)

    return mirrored(one)(p)


def headphones(p):
    q = p.copy()
    q[:, 1] = (q[:, 1] - 0.020) * 0.62 + 0.020
    band = clip(ring(q, (0, 0.020, 1.470), (0, 1, 0), 0.1865, 0.0120), 1.452 - p[:, 2], 0.004)
    cup = mirrored(lambda q: tube(q, (0.160, 0.022, 1.424), (0.194, 0.022, 1.424), 0.050, 0.044, 0.012))(p)
    return np.minimum(band, cup)


def headphone_pads(p):
    return mirrored(lambda q: tube(q, (0.146, 0.022, 1.424), (0.164, 0.022, 1.424), 0.046, 0.046, 0.009))(p)


# ---- parts: name, region, shape, box, cell size, triangles ----

WIDE = ((-0.60, -0.22, 0.70), (0.60, 0.22, 1.30))
HEAD = ((-0.24, -0.24, 1.22), (0.24, 0.30, 1.74))

PARTS = {
    "face": (SKIN, face, ((-0.19, -0.19, 1.12), (0.19, 0.19, 1.66)), 0.0085, 1100),
    "arms": (SKIN, arms_from(0.085), WIDE, 0.0066, 1350),
    "hands": (SKIN, arms_from(UPPER + FORE - 0.030), WIDE, 0.0066, 1050),
    "legs": (LEGS, legs, ((-0.20, -0.14, 0.05), (0.20, 0.16, 0.92)), 0.0105, 1000),
    "shoes": (SHOE, shoes, ((-0.15, -0.18, 0.0), (0.15, 0.08, 0.13)), 0.0075, 420),
    "soles": (SOLE, soles, ((-0.15, -0.18, -0.01), (0.15, 0.08, 0.04)), 0.0065, 240),
    "eyes": (INK, eyes, ((-0.09, -0.18, 1.39), (0.09, -0.10, 1.46)), 0.0032, 180),
    "glints": (WHITE, glints, ((-0.09, -0.18, 1.41), (0.09, -0.12, 1.45)), 0.0016, 60),
    "brows": (HAIR, brows, ((-0.11, -0.18, 1.45), (0.11, -0.08, 1.50)), 0.0032, 140),
    "smile": (LIPS, smile, ((-0.05, -0.17, 1.33), (0.05, -0.10, 1.37)), 0.0028, 110),
    "tee": (TOP, tee, WIDE, 0.0105, 1100),
    "tee_trim": (TRIM, tee_trim, ((-0.09, -0.09, 1.17), (0.09, 0.09, 1.25)), 0.005, 240),
    "hoodie": (TOP, hoodie, WIDE, 0.0092, 1800),
    "hoodie_trim": (TRIM, hoodie_trim, WIDE, 0.0062, 900),
    "shirt": (TOP, shirt, WIDE, 0.0092, 1400),
    "shirt_trim": (TRIM, shirt_trim, WIDE, 0.0058, 800),
    "blazer": (TOP, blazer, WIDE, 0.0095, 1700),
    "blazer_trim": (TRIM, blazer_trim, WIDE, 0.0075, 800),
    "lapels": (TOP, lapels, ((-0.15, -0.16, 0.88), (0.15, 0.14, 1.26)), 0.0052, 800),
    "hair_short": (HAIR, hair_short, HEAD, 0.0076, 1100),
    "hair_side": (HAIR, hair_side, HEAD, 0.0076, 1100),
    "hair_crop": (HAIR, hair_crop, HEAD, 0.0078, 600),
    "hair_curly": (HAIR, hair_curly, HEAD, 0.0088, 1500),
    "hair_bob": (HAIR, hair_bob, HEAD, 0.0090, 800),
    "hair_long": (HAIR, hair_long, ((-0.24, -0.24, 0.98), (0.24, 0.30, 1.72)), 0.0098, 950),
    "hair_bun": (HAIR, hair_bun, HEAD, 0.0090, 800),
    "hair_pony": (HAIR, hair_pony, HEAD, 0.0090, 800),
    "headscarf": (GEAR, headscarf, ((-0.24, -0.24, 1.04), (0.24, 0.26, 1.72)), 0.0095, 900),
    "beard": (HAIR, beard, ((-0.16, -0.19, 1.24), (0.16, 0.05, 1.45)), 0.0062, 500),
    "doppi": (INK, doppi, ((-0.20, -0.20, 1.46), (0.20, 0.24, 1.70)), 0.0080, 420),
    "doppi_trim": (WHITE, doppi_trim, ((-0.20, -0.20, 1.46), (0.20, 0.24, 1.70)), 0.0036, 900),
    "glasses": (GEAR2, glasses, ((-0.20, -0.22, 1.37), (0.20, 0.08, 1.48)), 0.0030, 700),
    "headphones": (GEAR, headphones, ((-0.24, -0.08, 1.35), (0.24, 0.12, 1.70)), 0.0060, 620),
    "headphone_pads": (INK, headphone_pads, ((-0.20, -0.06, 1.35), (0.20, 0.10, 1.50)), 0.0062, 240),
}


def body(p):
    """Everything a normal person wears, for ambient occlusion."""
    d = np.minimum(face(p), bare_arms(p))
    d = np.minimum(d, legs(p))
    d = np.minimum(d, shoes(p))
    return np.minimum(d, join(torso(0.012)(p), sleeves(0.008, 0.95)(p), 0.045))


LEG_CUT = 0.055


def settle(p):
    """The figure is drawn with long legs; this shortens them and lowers the rest."""
    q = np.array(p, float)
    z = q[..., 2]
    q[..., 2] = np.where(z > 0.76, z - LEG_CUT, np.where(z > 0.10, 0.10 + (z - 0.10) * (0.66 - LEG_CUT) / 0.66, z))
    return q


# ---- weights ----


def _split(weights, chain_names, s, joints, width):
    """Shares along a chain: s is the distance from its start, joints where one bone hands over."""
    left = np.ones(len(s))
    for name, joint, w in zip(chain_names[1:], joints, width):
        k = smooth(joint - w, joint + w, s)
        weights.append((chain_names[chain_names.index(name) - 1], left * (1 - k)))
        left = left * k
    weights.append((chain_names[-1], left))


def weights(name, p):
    """bone -> share for every point of a part."""
    n = len(p)
    one = np.ones(n)
    if name in ("eyes", "glints"):
        return {"eyes": one}
    if name == "brows":
        return {"brows": one}
    if name == "smile":
        return {"mouth": one}
    if name.startswith(("hair_", "beard", "doppi", "glasses", "headphone")) and name != "hair_long":
        return {"head": one}

    out = {}

    def add(bone, share):
        out[bone] = out.get(bone, 0.0) + share

    x = np.abs(p[:, 0])
    tags = [("L", p[:, 0] >= 0), ("R", p[:, 0] < 0)]
    q = p.copy()
    q[:, 0] = x

    if name in ("legs", "shoes", "soles"):
        if name == "legs":
            hip = smooth(0.835, 0.690, p[:, 2])
            inner = smooth(-0.004, 0.030, x)
            leg = hip * inner + smooth(0.74, 0.66, p[:, 2]) * (1 - inner)
        else:
            leg = one
        add("hips", 1 - leg)
        s = JOINT["thigh.L"][2] - p[:, 2]
        parts = []
        _split(parts, ["thigh", "shin", "foot"], s, [THIGH, THIGH + SHIN + 0.012], [0.062, 0.020])
        if name != "legs":
            toe = smooth(-0.070, -0.108, p[:, 1])
            parts = [("foot", 1 - toe), ("toes", toe)]
        for bone, share in parts:
            for tag, mask in tags:
                add(f"{bone}.{tag}", leg * share * mask)
        return out

    trunk = torso(0.012)(p)
    limb = arms(0.052, 0.045, 0.036)(p)
    s = (q - JOINT["upperarm.L"]) @ ARM
    arm = smooth(-0.034, 0.034, trunk - limb) * smooth(-0.045, 0.060, s)
    if name in ("arms", "hands"):
        arm = smooth(-0.045, 0.030, s)
    if name in ("face", "headscarf", "hair_long", "tee_trim", "lapels"):
        arm = np.zeros(n)
    if name == "blazer_trim":
        arm = smooth(UPPER, UPPER + 0.08, s)  # the cuffs go with the arms, the shirt front stays
    parts = []
    _split(parts, ["upperarm", "forearm", "hand", "fingers"], s, [UPPER, UPPER + FORE, UPPER + FORE + 0.066], [0.046, 0.020, 0.012])
    if name not in ("arms", "hands"):
        parts = []
        _split(parts, ["upperarm", "forearm", "hand"], s, [UPPER, UPPER + FORE + 0.02], [0.046, 0.018])
    for bone, share in parts:
        for tag, mask in tags:
            add(f"{bone}.{tag}", arm * share * mask)

    rest = 1 - arm
    z = p[:, 2]
    column = []
    if name == "face":
        joints, width = [0.88, 1.01, 1.205, 1.285], [0.05, 0.06, 0.030, 0.030]
    elif name == "headscarf":
        joints, width = [0.88, 1.01, 1.185, 1.270], [0.05, 0.06, 0.040, 0.050]
    elif name == "hair_long":
        joints, width = [0.88, 1.01, 1.120, 1.270], [0.05, 0.06, 0.080, 0.110]
    else:
        joints, width = [0.88, 1.01, 1.235, 1.40], [0.05, 0.065, 0.030, 0.030]
    _split(column, ["hips", "spine", "chest", "neck", "head"], z, joints, width)
    for bone, share in column:
        if bone == "chest" and name not in ("face", "headscarf", "hair_long"):
            girdle = smooth(0.055, 0.135, x) * smooth(1.045, 1.125, z)
            for tag, mask in tags:
                add(f"shoulder.{tag}", rest * share * girdle * mask)
            share = share * (1 - girdle)
        add(bone, rest * share)
    return out
