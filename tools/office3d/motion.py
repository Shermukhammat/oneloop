"""How the office people move: poses built with inverse kinematics, sampled at 30 frames a second.

Angles are radians. Forward is -Y, the person's left is +X. A rotation (pitch, roll, yaw) leans
forward, leans to the person's left and turns to the person's left.
"""

import numpy as np

import people
from people import ARM, THUMB, settle

FPS = 30
REST = {name: (settle(a), settle(b), parent) for name, (a, b, parent) in people.BONES.items()}
JOINT = {name: bone[0] for name, bone in REST.items()}
ORDER = list(REST)

SEAT = 0.455  # height of the hips on an office chair
DESK = 0.600  # height of a desk top
KEYS = np.array([0.0, -0.335, DESK + 0.022])  # middle of the keyboard, the person's seat at the origin


def norm(v):
    v = np.asarray(v, float)
    return v / max(np.linalg.norm(v), 1e-9)


def rx(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def ry(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rz(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def turn(r):
    return rz(r[2]) @ rx(r[0]) @ ry(r[1])


def about(axis, a):
    x, y, z = norm(axis)
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + np.sin(a) * k + (1 - np.cos(a)) * (k @ k)


def frame(d, t):
    d = norm(d)
    t = np.asarray(t, float)
    t = norm(t - (t @ d) * d)
    return np.stack([d, t, np.cross(d, t)], 1)


def arm_dir(s):
    return ARM * np.array([s, 1, 1])


# ---- controls -> bones ----


def relaxed(s, fwd=0.02, out=0.13, twist=0.25, elbow=0.28, wrist=0.05, curl=0.35):
    return {"fk": (fwd, out, twist, elbow, wrist), "curl": curl}


def hold(at, elbow, fingers, thumb, curl=0.4, space="world"):
    return {"ik": (np.asarray(at, float), np.asarray(elbow, float), np.asarray(fingers, float), np.asarray(thumb, float)), "curl": curl, "space": space}


def planted(s, x=0.088, y=0.008, yaw=0.10, roll=0.0, lift=0.0):
    return {"at": np.array([s * x, y, lift]), "yaw": s * yaw, "roll": roll}


def pose(**changes):
    p = {
        "hips": np.zeros(3), "hips_rot": np.zeros(3), "spine": np.zeros(3), "chest": np.zeros(3),
        "neck": np.zeros(3), "head": np.zeros(3), "shrug": np.zeros(2),
        "foot.L": planted(1), "foot.R": planted(-1), "arm.L": relaxed(1), "arm.R": relaxed(-1),
        "knee.L": None, "knee.R": None,
    }
    p.update(changes)
    return p


def solve(p, memory=None):
    """Rotations of every bone in the model's space, relative to the rest pose, and the hips' place.

    memory holds how far each forearm was turned one frame ago, so a turn never jumps to the
    other way round.
    """
    d, at = {"root": np.eye(3)}, {"root": np.zeros(3)}
    at["hips"] = JOINT["hips"] + np.asarray(p["hips"], float)
    d["hips"] = turn(p["hips_rot"])
    for name, parent in (("spine", "hips"), ("chest", "spine"), ("neck", "chest"), ("head", "neck")):
        at[name] = at[parent] + d[parent] @ (JOINT[name] - JOINT[parent])
        d[name] = d[parent] @ turn(p[name])
    for name in ("eyes", "brows", "mouth"):
        d[name] = d["head"]

    for i, (tag, s) in enumerate((("L", 1.0), ("R", -1.0))):
        # leg
        foot = p[f"foot.{tag}"]
        ankle0, ball0 = JOINT[f"foot.{tag}"], JOINT[f"toes.{tag}"]
        roll, yaw = foot["roll"], foot["yaw"]
        r = rz(yaw) @ rx(roll)
        ground = np.array([ankle0[0], ankle0[1], 0.0])
        if roll >= 0:
            pivot = ball0 * np.array([1, 1, 0])
        else:
            pivot = np.array([ankle0[0], ankle0[1] + 0.045, 0.0])
        local = rz(yaw) @ (pivot - ground) + r @ (ankle0 - pivot)
        ankle = foot["at"] + local
        hip = at["hips"] + d["hips"] @ (JOINT[f"thigh.{tag}"] - JOINT["hips"])
        a = np.linalg.norm(JOINT[f"shin.{tag}"] - JOINT[f"thigh.{tag}"])
        b = np.linalg.norm(ankle0 - JOINT[f"shin.{tag}"])
        knee_to = p[f"knee.{tag}"]
        hint = norm(knee_to) if knee_to is not None else rz(0.5 * (yaw + p["hips_rot"][2])) @ np.array([0, -1.0, 0])
        to = ankle - hip
        dist = np.clip(np.linalg.norm(to), 0.08, a + b - 0.0005)
        to = norm(to)
        ca = np.clip((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1)
        side = norm(hint - (hint @ to) * to)
        knee = hip + a * (ca * to + np.sqrt(1 - ca * ca) * side)
        u, v = norm(knee - hip), norm(hip + dist * to - knee)
        lateral = -norm(np.cross(to, side))
        rest_u = norm(JOINT[f"shin.{tag}"] - JOINT[f"thigh.{tag}"])
        rest_v = norm(ankle0 - JOINT[f"shin.{tag}"])
        x = np.array([1.0, 0, 0])
        d[f"thigh.{tag}"] = frame(u, lateral) @ frame(rest_u, x).T
        d[f"shin.{tag}"] = frame(v, lateral) @ frame(rest_v, x).T
        d[f"foot.{tag}"] = r
        d[f"toes.{tag}"] = rz(yaw) @ rx(min(roll, 0.0) + max(roll, 0.0) * 0.12) if roll > 0 else r

        # arm
        arm = p[f"arm.{tag}"]
        rest_arm = arm_dir(s)
        chest = d["chest"]
        lift = p["shrug"][i]
        la, lb = people.UPPER, people.FORE

        def shoulder(raise_by):
            r = chest @ ry(-s * raise_by)
            base = at["chest"] + chest @ (JOINT[f"shoulder.{tag}"] - JOINT["chest"])
            return r, base + r @ (JOINT[f"upperarm.{tag}"] - JOINT[f"shoulder.{tag}"])

        clav, sh = shoulder(lift)
        if "fk" in arm:
            fwd, out, twist, elbow, wrist = arm["fk"]
            u = norm([s * np.sin(out), -np.sin(fwd) * np.cos(out), -np.cos(fwd) * np.cos(out)])
            f = np.array([0, -np.cos(fwd), np.sin(fwd)])
            f = norm(f - (f @ u) * u)
            f = about(u, -s * twist) @ f
            v = np.cos(elbow) * u + np.sin(elbow) * f
            t = -np.sin(elbow) * u + np.cos(elbow) * f
            palm = s * np.cross(v, t)
            hd = np.cos(wrist) * v + np.sin(wrist) * palm
            u, f, v, t, hd = (chest @ q for q in (u, f, v, t, hd))
            tf, ht = t, t
        else:
            wrist, hint, hd, ht = arm["ik"]
            if arm.get("space") == "chest":
                home = at["chest"]
                wrist = home + chest @ (wrist - JOINT["chest"])
                hint, hd, ht = chest @ hint, chest @ hd, chest @ ht
            elif arm.get("space") == "head":
                wrist = at["head"] + d["head"] @ (wrist - JOINT["head"])
                hd, ht = d["head"] @ hd, d["head"] @ ht
                hint = chest @ hint
            high = np.arcsin(np.clip((wrist - sh)[2] / max(np.linalg.norm(wrist - sh), 1e-6), -1, 1))
            clav, sh = shoulder(lift + 0.34 * np.clip((high + 0.25) / 1.6, 0, 1))
            to = wrist - sh
            dist = np.clip(np.linalg.norm(to), 0.10, la + lb - 0.0005)
            to = norm(to)
            ca = np.clip((la * la + dist * dist - lb * lb) / (2 * la * dist), -1, 1)
            side = norm(hint - (hint @ to) * to)
            elbow = sh + la * (ca * to + np.sqrt(1 - ca * ca) * side)
            u, v = norm(elbow - sh), norm(sh + dist * to - elbow)
            f = v - (v @ u) * u
            sin, cos = np.linalg.norm(f), v @ u
            f = f / sin if sin > 1e-3 else -side
            t = cos * f - sin * u
            hand_t = norm(np.asarray(ht) - (np.asarray(ht) @ v) * v)
            a = np.arctan2(np.cross(t, hand_t) @ v, t @ hand_t)
            if memory is not None:
                if tag in memory:
                    a += 2 * np.pi * np.round((memory[tag] - a) / (2 * np.pi))
                memory[tag] = a
            tf = about(v, 0.55 * a) @ t
        d[f"shoulder.{tag}"] = clav
        d[f"upperarm.{tag}"] = frame(u, f) @ frame(rest_arm, THUMB).T
        d[f"forearm.{tag}"] = frame(v, tf) @ frame(rest_arm, THUMB).T
        hand = frame(hd, ht) @ frame(rest_arm, THUMB).T
        d[f"hand.{tag}"] = hand
        d[f"fingers.{tag}"] = hand @ about(-s * THUMB, arm["curl"])
    return d, at["hips"]


def wrist_of(p, tag):
    """Where a pose puts a wrist and how the hand lies there."""
    d, hips = solve(p)
    at = {"hips": hips}
    for name in ("spine", "chest", f"shoulder.{tag}", f"upperarm.{tag}", f"forearm.{tag}", f"hand.{tag}"):
        parent = REST[name][2]
        at[name] = at[parent] + d[parent] @ (JOINT[name] - JOINT[parent])
    s = 1.0 if tag == "L" else -1.0
    hand = d[f"hand.{tag}"]
    elbow = at[f"forearm.{tag}"] - 0.5 * (at[f"hand.{tag}"] + at[f"upperarm.{tag}"])
    return at[f"hand.{tag}"], norm(elbow), hand @ arm_dir(s), hand @ THUMB


# ---- time ----


def keys(t, points, loop=True):
    """Eases through (time, value) points; repeated values hold still."""
    ts = [k[0] for k in points]
    vs = [np.asarray(k[1], float) for k in points]
    if loop:
        ts = [ts[-1] - 1] + ts + [ts[0] + 1]
        vs = [vs[-1]] + vs + [vs[0]]
    if t <= ts[0]:
        return vs[0]
    for i in range(len(ts) - 1):
        if t <= ts[i + 1]:
            k = (t - ts[i]) / max(ts[i + 1] - ts[i], 1e-9)
            k = k * k * (3 - 2 * k)
            return vs[i] * (1 - k) + vs[i + 1] * k
    return vs[-1]


def wavey(t, n=1, phase=0.0):
    return np.sin(2 * np.pi * (n * t + phase))


def reach(a, b, k):
    """Between two holds: the wrist moves straight, the hand turns the short way."""
    f0, f1 = frame(a[2], a[3]), frame(b[2], b[3])
    r = f1 @ f0.T
    angle = np.arccos(np.clip((np.trace(r) - 1) / 2, -1, 1))
    if angle > 1e-4:
        axis = np.array([r[2, 1] - r[1, 2], r[0, 2] - r[2, 0], r[1, 0] - r[0, 1]])
        if np.linalg.norm(axis) < 1e-5:
            axis = np.array([1.0, 0, 0])
        f0 = about(axis, angle * k) @ f0
    lerp = lambda i: np.asarray(a[i], float) * (1 - k) + np.asarray(b[i], float) * k
    return [lerp(0), lerp(1), f0[:, 0], f0[:, 1]]


def as_hold(p):
    """The same pose with both arms described by where the wrists are."""
    q = dict(p)
    for tag in ("L", "R"):
        at, elbow, fingers, thumb = wrist_of(p, tag)
        q[f"arm.{tag}"] = hold(at, elbow, fingers, thumb, p[f"arm.{tag}"]["curl"])
    return q


# ---- standing ----


def stand(t):
    shift = keys(t, [(0.05, 0.0), (0.22, 1.0), (0.48, 1.0), (0.64, -0.6), (0.9, -0.6)])
    look = keys(t, [(0.0, 0.0), (0.12, 0.0), (0.2, 0.42), (0.36, 0.42), (0.46, -0.1), (0.62, -0.35), (0.78, -0.35), (0.9, 0.0)])
    b = wavey(t, 2)
    return pose(
        hips=(0.020 * shift, 0.0, -0.006 - 0.003 * abs(shift)),
        hips_rot=(0.0, -0.035 * shift, 0.05 * shift),
        spine=(0.010 + 0.006 * b, 0.03 * shift, 0.05 * look),
        chest=(0.012 + 0.010 * b, 0.025 * shift, 0.08 * look - 0.03 * shift),
        neck=(0.0, 0.0, 0.25 * look),
        head=(0.02 - 0.012 * b, 0.03 * look, 0.45 * look),
        shrug=np.array([0.02, 0.02]) * (1 + b),
        **{
            "arm.L": relaxed(1, 0.03 - 0.02 * shift + 0.008 * b, 0.12 + 0.01 * b, 0.35, 0.26 + 0.05 * shift, 0.06, 0.38),
            "arm.R": relaxed(-1, 0.03 + 0.02 * shift + 0.008 * b, 0.12 + 0.01 * b, 0.35, 0.28 - 0.04 * shift, 0.06, 0.42),
            "foot.L": planted(1, 0.094, 0.0, 0.16),
            "foot.R": planted(-1, 0.094, 0.018, 0.22),
        },
    )


STRIDE, WALK_FRAMES = 0.82, 26
STANCE = 0.60


def _step(ph, s):
    """One foot through a stride; ph = 0 when the heel lands."""
    ph = ph % 1.0
    start, end = -0.195, -0.195 + STRIDE * STANCE
    if ph < STANCE:
        k = ph / STANCE
        y = start + (end - start) * k
        roll = np.interp(k, [0.0, 0.16, 0.55, 0.78, 1.0], [-0.34, 0.0, 0.0, 0.30, 0.98])
        lift = 0.0
    else:
        k = (ph - STANCE) / (1 - STANCE)
        e = k * k * (3 - 2 * k) * 0.72 + k * 0.28
        y = end + (start - end) * e
        roll = np.interp(k, [0.0, 0.22, 0.55, 0.85, 1.0], [0.98, 0.86, 0.10, -0.32, -0.34])
        lift = 0.052 * np.sin(np.pi * min(1.0, k * 1.06)) ** 1.2 + 0.016 * np.sin(np.pi * k) ** 2
    return {"at": np.array([s * 0.066, y, max(0.0, lift)]), "yaw": s * 0.06, "roll": roll}


def _walk_body(t):
    c, s2 = np.cos(2 * np.pi * t), np.sin(2 * np.pi * (t - 0.05))
    bob = np.cos(4 * np.pi * (t - 0.32))
    return dict(
        hips=(0.017 * np.sin(2 * np.pi * (t - 0.05)), 0.0, -0.030 + 0.014 * bob),
        hips_rot=(0.045, -0.045 * s2, -0.13 * c),
        spine=(0.02 - 0.010 * bob, 0.030 * s2, 0.10 * c),
        chest=(0.020, 0.030 * s2, 0.14 * np.cos(2 * np.pi * (t - 0.02))),
        neck=(-0.02, 0.0, -0.05 * c),
        head=(-0.035 + 0.018 * np.cos(4 * np.pi * (t - 0.38)), -0.012 * s2, -0.06 * c),
        shrug=np.array([0.02, 0.02]) * (1 + bob),
        **{"foot.L": _step(t, 1), "foot.R": _step(t + 0.5, -1)},
    )


def walk(t):
    arms = {}
    for tag, s, ph in (("L", 1, 0.0), ("R", -1, 0.5)):
        swing = -np.cos(2 * np.pi * (t + ph - 0.03))
        late = -np.cos(2 * np.pi * (t + ph - 0.11))
        arms[f"arm.{tag}"] = relaxed(s, 0.06 + 0.42 * swing, 0.13, 0.30 + 0.10 * late, 0.42 + 0.24 * late, 0.04 - 0.08 * late, 0.45)
    return pose(**_walk_body(t), **arms)


CARD = np.array([0.0, -0.265, 1.005])  # middle of a carried card, in the rest pose's chest space


def _card_hands(dz=0.0):
    out = {}
    for tag, s in (("L", 1), ("R", -1)):
        at = CARD + np.array([s * 0.105, 0.072, -0.030 + dz])
        out[f"arm.{tag}"] = hold(at, (s * 0.75, 0.35, -0.6), (-s * 0.42, -0.88, 0.22), (-s * 0.10, 0.18, 1.0), 0.75, "chest")
    return out


def carry(t):
    body = _walk_body(t)
    body["chest"] = np.asarray(body["chest"]) * np.array([0.6, 0.6, 0.55])
    body["spine"] = np.asarray(body["spine"]) * np.array([1, 1, 0.8])
    body["head"] = np.asarray(body["head"]) + np.array([0.05, 0, 0])
    return pose(**body, **_card_hands(0.006 * np.cos(4 * np.pi * (t - 0.40))))


def talk(t):
    beat = wavey(t, 3)
    b = wavey(t, 2)
    open_ = keys(t, [(0.0, 0.25), (0.1, 1.0), (0.26, 0.9), (0.36, 0.3), (0.5, 0.35), (0.6, 1.0), (0.76, 0.85), (0.9, 0.25)])
    point = keys(t, [(0.0, 0.0), (0.34, 0.0), (0.42, 1.0), (0.54, 1.0), (0.64, 0.0)])
    sway = keys(t, [(0.0, 0.0), (0.3, 1.0), (0.7, -1.0)])
    r_at = np.array([-0.215 - 0.05 * open_, -0.190 - 0.04 * open_ - 0.06 * point, 0.865 + 0.055 * open_ + 0.12 * point + 0.014 * beat * (1 - point)])
    l_at = np.array([0.205 + 0.055 * open_, -0.175 - 0.035 * open_, 0.845 + 0.045 * open_ - 0.012 * beat])
    return pose(
        hips=(0.014 * sway, 0, -0.008),
        hips_rot=(0.0, -0.028 * sway, 0.05 * sway),
        spine=(0.025 + 0.006 * b, 0.022 * sway, 0.03 * sway),
        chest=(0.022 + 0.008 * b, 0.02 * sway, 0.05 * sway),
        head=(0.035 * beat * 0.6 + 0.02, 0.05 * sway, 0.10 * wavey(t, 1, 0.2)),
        shrug=np.array([0.05, 0.05]) * open_,
        **{
            "arm.R": hold(r_at, (-0.55, 0.35, -0.8), (0.22 - 0.35 * open_, -0.90, 0.10 + 0.55 * point), (0.25 - 0.95 * open_ + 0.9 * point, -0.15, 0.95 - 0.35 * open_), 0.30 + 0.35 * point, "world"),
            "arm.L": hold(l_at, (0.55, 0.35, -0.8), (-0.22 + 0.35 * open_, -0.90, 0.10), (-0.25 + 0.95 * open_, -0.15, 0.95 - 0.35 * open_), 0.30, "world"),
            "foot.L": planted(1, 0.096, -0.01, 0.16),
            "foot.R": planted(-1, 0.098, 0.02, 0.24),
        },
    )


def listen(t):
    nod = keys(t, [(0.0, 0.0), (0.12, 0.0), (0.16, 1.0), (0.20, 0.1), (0.24, 0.8), (0.30, 0.0), (0.62, 0.0), (0.66, 0.9), (0.71, 0.0)])
    b = wavey(t, 2)
    tilt = keys(t, [(0.0, 0.0), (0.35, 0.0), (0.45, 1.0), (0.85, 1.0), (0.95, 0.0)])
    grip = np.array([0.0, -0.165, 0.705])
    return pose(
        hips=(-0.012, 0, -0.006),
        hips_rot=(0, 0.03, -0.03),
        spine=(0.012 + 0.006 * b, -0.02, 0),
        chest=(0.012 + 0.010 * b, -0.015, 0.02),
        head=(0.04 + 0.16 * nod, 0.09 * tilt, 0.04 * tilt),
        **{
            "arm.R": hold(grip + (-0.052, 0.022, 0.004 + 0.003 * b), (-0.75, 0.45, -0.3), (0.86, -0.36, -0.36), (0.18, -0.55, 0.80), 0.55),
            "arm.L": hold(grip + (0.055, 0.004, -0.012 + 0.003 * b), (0.75, 0.45, -0.3), (-0.86, -0.36, -0.36), (-0.18, -0.55, 0.80), 0.55),
            "foot.L": planted(1, 0.092, 0.012, 0.18),
            "foot.R": planted(-1, 0.092, -0.004, 0.14),
        },
    )


def pin(t):
    """Reaches up to the board in front and presses a card on it, or takes one off."""
    k = keys(t, [(0.0, 0.0), (0.42, 1.0), (0.60, 1.0), (1.0, 0.0)], False)
    push = keys(t, [(0.0, 0.0), (0.44, 0.0), (0.51, 1.0), (0.58, 0.0)], False)
    low, high = np.array([-0.150, -0.255, 0.905]), np.array([-0.075, -0.345, 1.300])
    at = low * (1 - k) + high * k + np.array([0, -0.035 * push, 0])
    arc = np.sin(np.pi * k) * 0.02
    a = as_hold(pose())["arm.L"]["ik"]
    return pose(
        hips=(-0.008 * k, -0.02 * k, 0.012 * k - 0.006),
        hips_rot=(0.02 * k, 0.02 * k, 0.10 * k),
        spine=(0.02 * k, 0.05 * k, 0.06 * k),
        chest=(-0.04 * k, 0.05 * k, 0.10 * k),
        neck=(-0.05 * k, 0, 0),
        head=(0.10 - 0.36 * k, 0, -0.12 * k),
        **{
            "arm.R": hold(at + (0, -arc, 0), (-0.75, 0.30, -0.55), (0.10 + 0.05 * k, -0.62 + 0.10 * k, 0.40 + 0.5 * k), (0.92, -0.15, 0.10), 0.62),
            "arm.L": hold(a[0] + np.array([0.0, -0.02, 0.02]) * k, a[1], a[2], a[3], 0.4),
            "foot.L": planted(1, 0.090, 0.012, 0.12, 0.28 * k),
            "foot.R": planted(-1, 0.090, -0.012, 0.12, 0.10 * k),
        },
    )


def write(t):
    """Writes a line on the board, steps back with the eyes, writes the next."""
    line = keys(t, [(0.0, 0.0), (0.40, 1.0), (0.50, 0.0), (0.90, 1.0)])
    pen = 1 - keys(t, [(0.0, 0.0), (0.39, 0.0), (0.44, 1.0), (0.50, 0.0), (0.89, 0.0), (0.95, 1.0)])
    row = keys(t, [(0.0, 0.0), (0.42, 0.0), (0.50, 1.0), (0.92, 1.0)])
    jitter = np.array([0.010 * wavey(t, 13), 0, 0.014 * wavey(t, 17)]) * pen
    at = np.array([-0.235 + 0.23 * line, -0.305 + 0.035 * (1 - pen), 1.175 - 0.075 * row]) + jitter
    b = wavey(t, 2)
    a = as_hold(pose())["arm.L"]["ik"]
    return pose(
        hips=(-0.014 + 0.016 * line, 0, -0.006),
        hips_rot=(0.02, 0.02, 0.05 * line),
        spine=(0.02, 0.02, -0.03 + 0.05 * line),
        chest=(0.0 + 0.008 * b, 0.03, -0.05 + 0.10 * line),
        neck=(-0.04, 0, -0.05 + 0.10 * line),
        head=(-0.06 + 0.05 * row, 0.03, -0.14 + 0.20 * line),
        **{
            "arm.R": hold(at, (-0.80, 0.25, -0.45), (0.16, -0.76, 0.60), (0.86, 0.26, 0.10), 0.95),
            "arm.L": hold(a[0] + np.array([0.0, -0.01, 0.015]), a[1], a[2], a[3], 0.4),
            "foot.L": planted(1, 0.096, 0.012, 0.14),
            "foot.R": planted(-1, 0.096, -0.010, 0.16),
        },
    )


def coffee(t):
    sip = keys(t, [(0.0, 0.0), (0.30, 0.0), (0.44, 1.0), (0.58, 1.0), (0.72, 0.0)])
    tip = keys(t, [(0.0, 0.0), (0.42, 0.0), (0.49, 1.0), (0.55, 1.0), (0.62, 0.0)])
    b = wavey(t, 2)
    shift = keys(t, [(0.0, -0.3), (0.2, 1.0), (0.75, 1.0)])
    low = np.array([-0.095, -0.215, 0.900 + 0.004 * b])
    high = np.array([-0.118, -0.225, 1.195])
    at = low * (1 - sip) + high * sip + np.array([-0.045 * np.sin(np.pi * sip), -0.02 * np.sin(np.pi * sip), 0])
    return pose(
        hips=(0.016 * shift, 0, -0.008),
        hips_rot=(0, -0.03 * shift, 0.04),
        spine=(0.0 + 0.006 * b, 0.025 * shift, 0.02),
        chest=(0.008 + 0.010 * b - 0.03 * tip, 0.02 * shift, 0.03),
        neck=(-0.03 * tip, 0, 0.05 * wavey(t, 1)),
        head=(0.03 - 0.17 * tip, 0.02, 0.16 * wavey(t, 1) * (1 - sip)),
        shrug=np.array([0.0, 0.05 * sip]),
        **{
            "arm.R": hold(at, (-0.72 - 0.25 * sip, 0.30, -0.62 + 0.35 * sip), (0.92, -0.38, 0.05), (0.02 + 0.10 * tip, 0.12 + 0.50 * tip, 1.0), 1.05),
            "arm.L": relaxed(1, 0.05, 0.14, 0.35, 0.30, 0.06, 0.4),
            "foot.L": planted(1, 0.094, 0.0, 0.14),
            "foot.R": planted(-1, 0.098, 0.022, 0.30),
        },
    )


def wave(t):
    k = keys(t, [(0.0, 0.0), (0.22, 1.0), (0.80, 1.0), (1.0, 0.0)], False)
    swing = np.sin(2 * np.pi * 4.0 * (t - 0.2) / 0.62) * keys(t, [(0.0, 0.0), (0.2, 0.0), (0.3, 1.0), (0.72, 1.0), (0.82, 0.0)], False)
    rest = as_hold(pose())["arm.R"]["ik"]
    up = (np.array([-0.265 - 0.035 * swing, -0.085, 1.300]), np.array([-0.9, 0.1, -0.4]), np.array([-0.05 - 0.42 * swing, -0.10, 1.0]), np.array([1.0, 0.12, 0.05]))
    arm = reach(rest, up, k)
    arm[0] = arm[0] + np.array([-0.06, -0.05, 0]) * np.sin(np.pi * k)
    return pose(
        hips=(0.014 * k, 0, -0.006),
        hips_rot=(0, -0.03 * k, 0.0),
        chest=(-0.02 * k, 0.05 * k, 0.02 * swing),
        head=(-0.04 * k, -0.07 * k, 0.04 * k),
        **{"arm.R": hold(*arm, 0.38 - 0.30 * k), "foot.L": planted(1, 0.092, 0.0, 0.14), "foot.R": planted(-1, 0.092, 0.01, 0.16)},
    )


def cheer(t):
    jump = keys(t, [(0.0, 0.0), (0.14, -1.0), (0.24, 0.6)], False) if t < 0.24 else 0.0
    air = np.clip((t - 0.20) / 0.26, 0, 1)
    hop = 4 * air * (1 - air) * 0.13
    land = keys(t, [(0.0, 0.0), (0.44, 0.0), (0.51, 1.0), (0.66, 0.0)], False)
    crouch = max(0.0, -jump) * 0.075 + land * 0.055
    k = keys(t, [(0.0, 0.0), (0.14, 0.25), (0.28, 1.0), (0.70, 1.0), (1.0, 0.0)], False)
    pump = np.sin(2 * np.pi * 3.0 * t) * keys(t, [(0.0, 0.0), (0.45, 0.0), (0.55, 1.0), (0.75, 0.6), (0.9, 0.0)], False)
    rest = as_hold(pose())
    arms = {}
    for tag, s in (("L", 1), ("R", -1)):
        low = rest[f"arm.{tag}"]["ik"]
        up = (np.array([s * 0.318, -0.055 - 0.02 * pump, 1.420 + 0.040 * pump]), np.array([s * 0.80, -0.10, -0.75]), np.array([s * 0.12, -0.08, 1.0]), np.array([-s * 0.95, 0.25, 0.0]))
        q = reach(low, up, k)
        q[0] = q[0] + np.array([s * 0.09, -0.10, 0]) * np.sin(np.pi * k) + np.array([0, 0, hop - crouch])
        arms[f"arm.{tag}"] = hold(*q, 0.4 + 1.1 * k)
    toe = 0.85 * np.sin(np.pi * air)
    return pose(
        hips=(0, 0, hop - crouch - 0.006 + 0.02 * np.sin(np.pi * air)),
        hips_rot=(0.18 * max(0, -jump) + 0.10 * land, 0, 0),
        spine=(0.05 * max(0, -jump) - 0.05 * k, 0, 0),
        chest=(-0.08 * k, 0, 0.05 * pump),
        head=(-0.16 * k + 0.12 * max(0, -jump), 0.05 * pump, 0),
        **arms,
        **{f"foot.{tag}": planted(s, 0.092, 0.0, 0.12, toe, hop) for tag, s in (("L", 1), ("R", -1))},
    )


# ---- at the desk ----


def _legs_down(tuck=0.0, spread=0.0):
    return {
        "foot.L": {"at": np.array([0.098 + 0.02 * spread, -0.300, 0.0]), "yaw": 0.10 + 0.08 * spread, "roll": 0.0},
        "foot.R": {"at": np.array([-0.098 - 0.02 * spread, -0.300 + 0.135 * tuck, 0.0]), "yaw": -0.10 - 0.05 * spread, "roll": 0.55 * tuck},
    }


def _at_desk(**changes):
    base = dict(hips=np.array([0, 0.0, SEAT - JOINT["hips"][2]]), hips_rot=np.array([-0.04, 0, 0]), **_legs_down())
    base.update(changes)
    return pose(**base)


def _key_hand(s, dx=0.0, dy=0.0, dz=0.0):
    at = KEYS + np.array([s * 0.080 + dx, 0.108 + dy, 0.034 + dz])
    return hold(at, (s * 0.55, 0.62, -0.62), (-s * 0.22, -1.0, -0.13), (-s * 0.86, -0.10, -0.12), 0.42)


def typing(t):
    b = wavey(t, 2)
    arms = {}
    look = keys(t, [(0.0, 0.0), (0.36, 0.0), (0.42, 1.0), (0.52, 1.0), (0.58, 0.0)])
    pause = keys(t, [(0.0, 0.0), (0.70, 0.0), (0.735, 1.0), (0.79, 1.0), (0.825, 0.0)])
    busy = 1 - pause
    for tag, s, ph in (("L", 1, 0.0), ("R", -1, 0.37)):
        hop = busy * (0.0055 * max(0.0, wavey(t, 15, ph)) + 0.004 * max(0.0, wavey(t, 22, ph * 2)))
        slide = busy * (0.013 * wavey(t, 5, ph) + 0.007 * wavey(t, 9, ph))
        reach = busy * 0.007 * wavey(t, 7, ph + 0.2)
        arm = _key_hand(s, slide, reach, 0.004 + hop)
        arm["curl"] = 0.46 + busy * (0.20 * wavey(t, 15, ph + 0.25) + 0.13 * wavey(t, 22, ph * 2 + 0.25))
        arms[f"arm.{tag}"] = arm
    return _at_desk(
        hips_rot=np.array([0.03, 0, 0]),
        spine=(0.085 + 0.004 * b, 0, 0.012 * wavey(t, 1)),
        chest=(0.085 + 0.006 * b, 0.010 * wavey(t, 1, 0.1), 0.010 * wavey(t, 3)),
        neck=(-0.03, 0, 0),
        head=(0.02 + 0.13 * look + 0.012 * wavey(t, 3), 0.012 * wavey(t, 2, 0.3), 0.05 * wavey(t, 1, 0.4) * (1 - look)),
        **arms,
        **_legs_down(tuck=1.0),
    )


def seated(t):
    b = wavey(t, 2)
    look = keys(t, [(0.0, 0.0), (0.30, 0.0), (0.40, 1.0), (0.58, 1.0), (0.68, -0.4), (0.82, -0.4), (0.92, 0.0)])
    return _at_desk(
        hips_rot=np.array([-0.10, 0, 0]),
        spine=(-0.02 + 0.006 * b, 0.01, 0.03 * look),
        chest=(0.03 + 0.012 * b, 0.01, 0.05 * look),
        neck=(0, 0, 0.15 * look),
        head=(0.03 - 0.012 * b, 0.02 * look, 0.35 * look),
        **{
            "arm.L": hold((0.130, -0.165, 0.548 + 0.002 * b), (0.65, 0.45, -0.55), (-0.25, -0.93, -0.20), (-0.72, -0.05, 0.62), 0.45),
            "arm.R": hold((-0.130, -0.165, 0.548 + 0.002 * b), (-0.65, 0.45, -0.55), (0.25, -0.93, -0.20), (0.72, -0.05, 0.62), 0.45),
        },
    )


def think(t):
    b = wavey(t, 2)
    tilt = keys(t, [(0.0, 0.0), (0.18, 0.0), (0.30, 1.0), (0.62, 1.0), (0.74, 0.0)])
    tap = keys(t, [(0.0, 0.0), (0.40, 0.0), (0.43, 1.0), (0.46, 0.0), (0.49, 1.0), (0.52, 0.0), (0.55, 1.0), (0.58, 0.0)])
    scroll = 0.010 * wavey(t, 4) * keys(t, [(0.0, 1.0), (0.18, 1.0), (0.26, 0.0), (0.72, 0.0), (0.80, 1.0)])
    return _at_desk(
        hips_rot=np.array([0.04, 0.0, 0.02]),
        spine=(0.10 + 0.005 * b, 0.02, 0.02),
        chest=(0.09 + 0.007 * b, 0.03, 0.03),
        neck=(-0.02, 0.02, 0),
        head=(0.03 - 0.07 * tilt, 0.05 + 0.05 * tilt, 0.02 - 0.10 * tilt),
        **{
            "arm.L": hold((0.045, -0.158, 1.215 - 0.006 * tap), (0.35, -0.25, -1.0), (-0.36, -0.30, 0.95), (-0.45, 0.72, 0.25), 1.00 + 0.10 * tap, "head"),
            "arm.R": hold(KEYS + np.array([-0.235, 0.110 + scroll, 0.030]), (-0.60, 0.60, -0.55), (0.10, -1.0, -0.16), (0.90, 0.0, 0.25), 0.40),
        },
        **_legs_down(spread=0.4),
    )


def watch(t):
    b = wavey(t, 2)
    drum = keys(t, [(0.0, 0.0), (0.42, 0.0), (0.46, 1.0), (0.80, 1.0), (0.84, 0.0)])
    track = keys(t, [(0.0, -1.0), (0.22, 1.0), (0.26, -1.0), (0.48, 1.0), (0.52, -1.0), (0.74, 1.0), (0.78, -1.0), (0.98, 0.6)])
    r = hold((-0.120, -0.225, DESK + 0.040), (-0.85, 0.35, -0.35), (0.62, -0.78, -0.04), (0.42, -0.10, 0.88), 0.30)
    r["curl"] = 0.35 + 0.28 * drum * max(0.0, wavey(t, 12))
    return _at_desk(
        hips_rot=np.array([0.10, 0, 0]),
        spine=(0.13 + 0.004 * b, 0, 0),
        chest=(0.10 + 0.006 * b, 0, 0.01 * track),
        neck=(-0.10, 0, 0),
        head=(-0.09, 0.02, 0.055 * track),
        **{
            "arm.L": hold((0.115, -0.205, DESK + 0.040), (0.85, 0.35, -0.35), (-0.66, -0.75, -0.04), (-0.40, -0.10, 0.88), 0.40),
            "arm.R": r,
        },
        **_legs_down(tuck=0.6),
    )


def ask(t):
    sway = wavey(t, 1)
    small = wavey(t, 3)
    b = wavey(t, 2, 0.2)
    return _at_desk(
        hips_rot=np.array([-0.02, 0.02, 0]),
        spine=(0.0, 0.05, 0.02),
        chest=(-0.02 + 0.006 * b, 0.07, 0.03),
        neck=(-0.05, -0.02, 0),
        head=(-0.10, -0.06 + 0.02 * sway, 0.06 * sway),
        shrug=np.array([0.0, 0.05]),
        **{
            "arm.R": hold((-0.205 + 0.012 * small, -0.090, 1.150 + 0.006 * sway), (-0.75, -0.25, -0.45), (-0.02 + 0.16 * small, -0.06, 1.0), (0.92, 0.30, 0.0), 0.12),
            "arm.L": hold((0.110, -0.205, DESK + 0.040), (0.85, 0.35, -0.35), (-0.70, -0.70, -0.04), (-0.40, -0.10, 0.88), 0.35),
        },
        **_legs_down(),
    )


def fail(t):
    shake = wavey(t, 3) * keys(t, [(0.0, 0.0), (0.12, 0.0), (0.2, 1.0), (0.52, 1.0), (0.6, 0.0)])
    sigh = keys(t, [(0.0, 0.0), (0.62, 0.0), (0.74, 1.0), (0.86, 1.0), (0.96, 0.0)])
    arms = {}
    for tag, s in (("L", 1), ("R", -1)):
        arms[f"arm.{tag}"] = hold((s * 0.142, -0.070, 1.415), (s * 0.95, -0.50, -0.20), (-s * 0.42, 0.42, 0.80), (-s * 0.10, 0.86, -0.42), 0.55, "head")
    return _at_desk(
        hips_rot=np.array([0.08, 0, 0]),
        spine=(0.16 - 0.03 * sigh, 0, 0),
        chest=(0.17 - 0.05 * sigh, 0, 0.02 * shake),
        neck=(0.10, 0, 0.05 * shake),
        head=(0.16 + 0.06 * sigh, 0, 0.15 * shake),
        shrug=np.array([0.10, 0.10]) * (1 - 0.6 * sigh),
        **arms,
        **_legs_down(tuck=0.3, spread=0.6),
    )


def stretch(t):
    k = keys(t, [(0.0, 0.0), (0.30, 1.0), (0.66, 1.0), (1.0, 0.0)], False)
    lean = keys(t, [(0.0, 0.0), (0.36, 0.0), (0.46, 1.0), (0.58, -1.0), (0.68, 0.0)], False)
    low = seated(0.0)
    arms = {}
    for tag, s in (("L", 1), ("R", -1)):
        a = low[f"arm.{tag}"]["ik"]
        up = (np.array([s * 0.352 + 0.03 * lean, 0.045, 1.095 + 0.030 * s * lean]), np.array([s * 0.70, 0.15, -0.80]), np.array([s * 0.42, 0.05, 1.0]), np.array([-s * 0.85, -0.10, 0.40]))
        q = reach(a, up, k)
        q[0] = q[0] + np.array([s * 0.08, -0.10, 0]) * np.sin(np.pi * k)
        arms[f"arm.{tag}"] = hold(*q, 0.45 + 0.5 * k)
    return _at_desk(
        hips_rot=np.array([-0.10, 0, 0]),
        spine=(-0.02 - 0.10 * k, 0.05 * lean, 0),
        chest=(0.03 - 0.15 * k, 0.07 * lean, 0),
        neck=(-0.06 * k, 0, 0),
        head=(0.03 - 0.16 * k, 0.05 * lean, 0),
        **arms,
    )


def sit(t):
    """From standing in front of the chair to sitting on it; the seat is the origin."""
    feet = -0.300
    k = keys(t, [(0.0, 0.0), (0.88, 1.0)], False)
    down = k ** 1.25
    bend = np.sin(np.pi * np.clip(t / 0.95, 0, 1)) ** 1.1
    settle_ = keys(t, [(0.0, 0.0), (0.84, 0.0), (0.91, 1.0), (1.0, 0.0)], False)
    first, last = as_hold(stand(0.0)), seated(0.0)
    arms = {}
    for tag, s in (("L", 1), ("R", -1)):
        a, z = first[f"arm.{tag}"]["ik"], last[f"arm.{tag}"]["ik"]
        q = reach(a, z, k)
        q[0] = q[0] + np.array([0, feet * (1 - k), 0]) + np.array([s * 0.035, -0.10, 0.03]) * np.sin(np.pi * k)
        arms[f"arm.{tag}"] = hold(*q, 0.42)
    y = feet * (1 - k) + 0.03 * np.sin(np.pi * k)
    z = (JOINT["hips"][2] - 0.006) * (1 - down) + SEAT * down - 0.012 * settle_
    a0, b0 = stand(0.0), seated(0.0)
    mix = lambda name: np.asarray(a0[name]) * (1 - k) + np.asarray(b0[name]) * k
    legs = {}
    for tag, s in (("L", 1), ("R", -1)):
        f0, f1 = a0[f"foot.{tag}"], b0[f"foot.{tag}"]
        legs[f"foot.{tag}"] = {"at": (f0["at"] + (0, feet, 0)) * (1 - k) + f1["at"] * k, "yaw": f0["yaw"] * (1 - k) + f1["yaw"] * k, "roll": 0.0}
    return pose(
        hips=(0, y, z - JOINT["hips"][2]),
        hips_rot=mix("hips_rot") + (0.42 * bend, 0, 0),
        spine=mix("spine") + (0.14 * bend, 0, 0),
        chest=mix("chest") + (0.10 * bend, 0, 0),
        neck=mix("neck") - (0.12 * bend, 0, 0),
        head=mix("head") - (0.18 * bend, 0, 0),
        **arms,
        **legs,
    )


SOFA = 0.385


def relax(t):
    """Leaning back on the sofa with a phone."""
    b = wavey(t, 2)
    swipe = keys(t, [(0.0, 0.0), (0.20, 0.0), (0.24, 1.0), (0.28, 0.0), (0.44, 0.0), (0.48, 1.0), (0.52, 0.0), (0.80, 0.0)])
    foot = wavey(t, 5) * keys(t, [(0.0, 1.0), (0.4, 1.0), (0.5, 0.0), (0.85, 0.0), (0.95, 1.0)])
    return pose(
        hips=np.array([0, -0.02, SOFA - JOINT["hips"][2]]),
        hips_rot=np.array([-0.36, 0, 0]),
        spine=(0.04 + 0.006 * b, 0, 0.0),
        chest=(0.10 + 0.010 * b, 0, -0.03),
        neck=(0.16, 0, 0),
        head=(0.20, 0.04, -0.05 + 0.03 * wavey(t, 1)),
        **{
            "arm.R": hold((-0.055, -0.255, 0.720 + 0.004 * b), (-0.75, 0.15, -0.62), (0.30, -0.72, 0.62), (0.52, 0.50, 0.68), 0.95),
            "arm.L": hold((0.115 - 0.012 * swipe, -0.250, 0.700 + 0.004 * b), (0.75, 0.15, -0.62), (-0.66, -0.52, 0.45), (-0.30, 0.20, 0.92), 0.60 + 0.20 * swipe),
            "foot.L": {"at": np.array([0.105, -0.395, 0.0]), "yaw": 0.12, "roll": -0.10},
            "foot.R": {"at": np.array([0.030, -0.455, 0.145 + 0.006 * foot]), "yaw": 0.10, "roll": -0.42 + 0.10 * foot},
            "knee.R": np.array([-0.18, -0.6, 0.85]),
            "knee.L": np.array([0.10, -0.6, 0.85]),
        },
    )


# ---- free time and meetings ----


def discuss(t):
    """At a table with others: listens, nods, and explains with one hand now and then."""
    b = wavey(t, 3)
    say = keys(t, [(0.0, 0.0), (0.10, 0.0), (0.18, 1.0), (0.40, 1.0), (0.50, 0.0)])
    nod = keys(t, [(0.0, 0.0), (0.60, 0.0), (0.64, 1.0), (0.68, 0.1), (0.72, 0.9), (0.78, 0.0)])
    look = keys(t, [(0.0, 0.0), (0.16, 0.6), (0.36, 0.6), (0.52, -0.7), (0.84, -0.7), (0.95, 0.0)])
    beat = wavey(t, 7) * say
    low, high = np.array([-0.150, -0.345, DESK + 0.044]), np.array([-0.205, -0.380, DESK + 0.255])
    at = low * (1 - say) + high * say + np.array([0.012 * beat, 0, 0.022 * beat])
    return _at_desk(
        hips_rot=np.array([0.06, 0, 0]),
        spine=(0.09 + 0.004 * b, 0, 0.04 * look),
        chest=(0.07 + 0.006 * b, 0.02 * look, 0.06 * look),
        neck=(-0.05, 0, 0.12 * look),
        head=(-0.02 + 0.15 * nod, 0.03 * look, 0.28 * look),
        **{
            "arm.R": hold(at, (-0.80, 0.42, -0.42), (0.52 - 0.60 * say, -0.80, -0.02 + 0.28 * say), (0.55 - 0.90 * say, 0.0, 0.84), 0.40 - 0.20 * say),
            "arm.L": hold((0.150, -0.330, DESK + 0.042), (0.82, 0.40, -0.40), (-0.66, -0.75, -0.02), (-0.48, 0.0, 0.88), 0.42),
        },
        **_legs_down(tuck=0.4, spread=0.3),
    )


RALLY_HIT = 0.44  # the part of the swing at which the ball meets the paddle


def rally(t):
    """One stroke of table tennis; two players do it half a turn apart."""
    points = [0.0, 0.26, RALLY_HIT, 0.62, 0.92]
    along = lambda *values: keys(t, list(zip(points, values)))
    at = along((-0.150, -0.330, 0.850), (-0.420, -0.120, 0.790), (-0.275, -0.440, 0.850), (0.020, -0.430, 1.060), (-0.140, -0.330, 0.860))
    fingers = along((0.20, -0.96, 0.05), (-0.80, -0.52, -0.25), (-0.60, -0.78, -0.05), (0.62, -0.62, 0.42), (0.22, -0.95, 0.06))
    thumb = along((0.15, 0.10, 1.0), (-0.10, 0.10, 1.0), (0.05, 0.05, 1.0), (0.40, 0.30, 0.85), (0.15, 0.10, 1.0))
    twist = along(0.0, -0.55, -0.02, 0.36, 0.02)
    weight = along(0.0, -1.0, 0.3, 1.0, 0.1)
    bounce = wavey(t, 2)
    return pose(
        hips=(0.030 * weight, 0.045, -0.072 + 0.010 * bounce),
        hips_rot=(0.20, -0.02 * weight, 0.45 * twist),
        spine=(0.10, 0.02 * weight, 0.25 * twist),
        chest=(0.10, 0.02 * weight, 0.30 * twist),
        neck=(-0.10, 0, -0.40 * twist),
        head=(-0.16, 0, -0.45 * twist),
        **{
            "arm.R": hold(at, (-0.70, 0.45, -0.60), fingers, thumb, 0.85),
            "arm.L": hold((0.235 + 0.03 * weight, -0.235 - 0.05 * weight, 0.880 + 0.012 * bounce), (0.75, 0.35, -0.60), (-0.45, -0.80, 0.25), (-0.35, 0.10, 0.90), 0.45),
            "foot.L": planted(1, 0.155, -0.050, 0.30, 0.05 + 0.05 * max(0, -weight)),
            "foot.R": planted(-1, 0.160, 0.060, 0.45, 0.06 + 0.16 * max(0, weight)),
        },
    )


def arcade(t):
    """Plays at the machine: one hand on the stick, the other on the buttons."""
    lean = keys(t, [(0.0, 0.0), (0.16, -1.0), (0.30, -0.8), (0.42, 1.0), (0.58, 0.9), (0.74, 0.0)])
    push = keys(t, [(0.0, 0.0), (0.60, 0.0), (0.70, 1.0), (0.84, 1.0), (0.94, 0.0)])
    tap = max(0.0, wavey(t, 17)) * (0.5 + 0.5 * wavey(t, 3))
    stick = np.array([0.018 * np.sign(lean) * abs(lean) ** 0.5 + 0.010 * wavey(t, 5), 0.012 * wavey(t, 4), 0.0])
    return pose(
        hips=(0.022 * lean, 0.030 - 0.02 * push, -0.030 - 0.012 * push),
        hips_rot=(0.12 + 0.05 * push, -0.05 * lean, 0.03 * lean),
        spine=(0.08, -0.05 * lean, 0),
        chest=(0.10 + 0.05 * push, -0.05 * lean, 0.03 * lean),
        neck=(0.02, 0.03 * lean, 0),
        head=(0.12 - 0.05 * push, -0.05 * lean, 0.03 * wavey(t, 2)),
        shrug=np.array([0.06, 0.06]) * push,
        **{
            "arm.L": hold(np.array([0.140, -0.350, 0.985]) + stick, (0.75, 0.35, -0.55), (-0.20, -0.90, -0.35), (-0.80, 0.0, 0.45), 0.95),
            "arm.R": hold((-0.130 + 0.012 * wavey(t, 6), -0.320, 0.955 - 0.010 * tap), (-0.75, 0.35, -0.55), (0.12, -0.96, -0.25), (0.90, 0.05, 0.15), 0.38 + 0.18 * tap),
            "foot.L": planted(1, 0.110, 0.0, 0.18),
            "foot.R": planted(-1, 0.115, 0.055, 0.28, 0.10 * max(0, lean)),
        },
    )


BEAN = 0.270  # height of the hips in a bean bag


def play(t):
    """Deep in a bean bag with a gamepad, steering with the whole body."""
    b = wavey(t, 2)
    steer = keys(t, [(0.0, 0.0), (0.12, 1.0), (0.26, 0.8), (0.36, -1.0), (0.52, -0.8), (0.62, 0.0), (0.80, 0.0), (0.86, 0.6), (0.94, 0.0)])
    tap = max(0.0, wavey(t, 19))
    grip = np.array([0.030 * steer, -0.335, 0.560 + 0.010 * b + 0.018 * abs(steer)])
    roll = 0.30 * steer
    side = np.array([np.cos(roll), 0, -np.sin(roll)])
    return pose(
        hips=np.array([0, 0.0, BEAN - JOINT["hips"][2]]),
        hips_rot=np.array([-0.58, 0, 0]),
        spine=(0.12, 0.05 * steer, 0),
        chest=(0.16 + 0.010 * b, 0.07 * steer, 0),
        neck=(0.14, 0.03 * steer, 0),
        head=(0.16, 0.08 * steer, 0),
        **{
            "arm.R": hold(grip - 0.082 * side, (-0.80, 0.20, -0.55), (0.22, -0.82, 0.52), (0.62, 0.36, 0.70), 0.90),
            "arm.L": hold(grip + 0.082 * side, (0.80, 0.20, -0.55), (-0.22, -0.82, 0.52), (-0.62, 0.36, 0.70), 0.86 + 0.10 * tap),
            "foot.L": {"at": np.array([0.150, -0.520, 0.0]), "yaw": 0.20, "roll": 0.0},
            "foot.R": {"at": np.array([-0.150, -0.470, 0.0]), "yaw": -0.22, "roll": 0.0},
            "knee.L": np.array([0.22, -0.5, 0.85]),
            "knee.R": np.array([-0.22, -0.5, 0.85]),
        },
    )


BED = 0.345  # height of the mattress


def nap(t):
    """Asleep on the back, the head behind and the feet ahead."""
    b = 0.5 - 0.5 * np.cos(2 * np.pi * 2 * t)
    return pose(
        hips=np.array([0, 0.0, BED + 0.105 - JOINT["hips"][2]]),
        hips_rot=np.array([-np.pi / 2, 0, 0]),
        spine=(0.02 - 0.012 * b, 0, 0),
        chest=(0.04 + 0.020 * b, 0, 0),
        neck=(0.16, 0, 0.05),
        head=(0.10, 0.05, 0.22),
        **{
            "arm.R": hold((-0.060, 0.115, BED + 0.262 + 0.012 * b), (-0.95, -0.10, 0.10), (0.92, 0.30, -0.10), (0.25, 0.75, 0.45), 0.40),
            "arm.L": hold((0.265, -0.045, BED + 0.050), (0.90, 0.20, 0.10), (0.02, -1.0, -0.02), (-0.15, 0.0, 1.0), 0.50),
            "foot.L": {"at": np.array([0.085, -0.735, BED + 0.012]), "yaw": 0.32, "roll": -1.36},
            "foot.R": {"at": np.array([-0.085, -0.715, BED + 0.012]), "yaw": -0.36, "roll": -1.32},
            "knee.L": np.array([0.10, 0, 1.0]),
            "knee.R": np.array([-0.16, 0, 1.0]),
        },
    )


JOG, JOG_FRAMES, FLIGHT = 1.62, 20, 0.36


def _bound(ph, s):
    """One foot of a jog; ph = 0 when it lands. It is on the ground for less than half of the time."""
    ph = ph % 1.0
    start, end = -0.200, -0.200 + JOG * FLIGHT
    if ph < FLIGHT:
        k = ph / FLIGHT
        return {"at": np.array([s * 0.050, start + (end - start) * k, 0.0]), "yaw": s * 0.04, "roll": np.interp(k, [0.0, 0.18, 0.50, 1.0], [-0.12, 0.0, 0.14, 1.05])}
    k = (ph - FLIGHT) / (1 - FLIGHT)
    e = k * k * (3 - 2 * k)
    return {"at": np.array([s * 0.050, end + (start - end) * e, 0.235 * np.sin(np.pi * min(1.0, k * 1.12)) ** 1.3]), "yaw": s * 0.04, "roll": np.interp(k, [0.0, 0.30, 0.62, 0.90, 1.0], [1.05, 1.25, 0.30, -0.22, -0.12])}


def jog(t):
    c, late = np.cos(2 * np.pi * t), np.cos(2 * np.pi * (t - 0.05))
    bob = np.cos(4 * np.pi * (t - 0.43))
    arms = {}
    for tag, s, ph in (("L", 1, 0.0), ("R", -1, 0.5)):
        swing = -np.cos(2 * np.pi * (t + ph - 0.02))
        arms[f"arm.{tag}"] = relaxed(s, 0.02 + 0.62 * swing, 0.16, 0.42, 1.42 + 0.20 * swing, 0.02, 0.95)
    return pose(
        hips=(0.010 * np.sin(2 * np.pi * t), 0.0, -0.050 + 0.034 * bob),
        hips_rot=(0.12, -0.03 * np.sin(2 * np.pi * t), -0.17 * c),
        spine=(0.05, 0.02 * np.sin(2 * np.pi * t), 0.14 * c),
        chest=(0.06, 0, 0.20 * late),
        neck=(-0.08, 0, -0.08 * c),
        head=(-0.10 + 0.02 * bob, 0, -0.10 * c),
        shrug=np.array([0.04, 0.04]),
        **arms,
        **{"foot.L": _bound(t, 1), "foot.R": _bound(t + 0.5, -1)},
    )


# name -> (function, frames, loops)
CLIPS = {
    "stand": (stand, 180, True),
    "walk": (walk, WALK_FRAMES, True),
    "carry": (carry, WALK_FRAMES, True),
    "talk": (talk, 150, True),
    "listen": (listen, 150, True),
    "pin": (pin, 54, False),
    "write": (write, 150, True),
    "coffee": (coffee, 180, True),
    "wave": (wave, 66, False),
    "cheer": (cheer, 60, False),
    "sit": (sit, 30, False),
    "seated": (seated, 180, True),
    "type": (typing, 150, True),
    "think": (think, 180, True),
    "watch": (watch, 150, True),
    "ask": (ask, 90, True),
    "fail": (fail, 110, True),
    "stretch": (stretch, 96, False),
    "relax": (relax, 200, True),
    "discuss": (discuss, 240, True),
    "rally": (rally, 42, True),
    "arcade": (arcade, 150, True),
    "play": (play, 180, True),
    "nap": (nap, 200, True),
    "jog": (jog, JOG_FRAMES, True),
}
SPEED = STRIDE * FPS / WALK_FRAMES


def sample(name):
    """Every frame of a clip as bone rotations relative to the rest pose, and the hips' place."""
    f, frames, loop = CLIPS[name]
    n = frames + 1
    turns = {bone: np.empty((n, 3, 3)) for bone in ORDER}
    hips = np.empty((n, 3))
    memory = {}
    for i in range(n):
        d, at = solve(f(i / frames if not loop else (i % frames) / frames), memory)
        for bone in ORDER:
            turns[bone][i] = d[bone]
        hips[i] = at
    return turns, hips
