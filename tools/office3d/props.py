"""Small things people hold, modelled in the rest pose at the hand that carries them.

Each one is set up in the pose it is used in and then taken back to the rest pose with the right
hand, so the page only has to hang it on that hand's bone.
"""

import numpy as np
from mathutils import Matrix

import motion
from furniture import COAL, OWN, STEEL, WHITE, Piece
from motion import ARM, JOINT, THUMB, norm


class Held(Piece):
    """A piece that is moved from a pose to the rest pose of the right hand."""

    def __init__(self, name, pose):
        super().__init__(name, ground=False)
        turns, hips = motion.solve(pose)
        at = {"hips": hips}
        for bone in ("spine", "chest", "shoulder.R", "upperarm.R", "forearm.R", "hand.R"):
            parent = motion.REST[bone][2]
            at[bone] = at[parent] + turns[parent] @ (JOINT[bone] - JOINT[parent])
        self.wrist, self.hand = at["hand.R"], turns["hand.R"]
        self.along = self.hand @ (ARM * [-1, 1, 1])  # towards the fingertips
        self.thumb = self.hand @ THUMB
        self.palm = np.cross(self.thumb, self.along)  # out of the palm

    def rest(self):
        back = np.eye(4)
        back[:3, :3] = self.hand.T
        back[:3, 3] = JOINT["hand.R"] - self.hand.T @ self.wrist
        for me, _, _ in self.parts:
            me.transform(Matrix(back.tolist()))
        return self.finish(rays=32, reach=0.10)


def _turn(x, y, z):
    """The rotation whose columns are these directions, as Euler angles."""
    return tuple(Matrix(np.stack([x, y, z], 1).tolist()).to_euler())


def mug():
    p = Held("hand_mug", motion.coffee(0.0))
    up = norm(p.thumb)
    side = norm(p.palm)
    x, y = side, np.cross(up, side)
    foot = p.wrist + p.along * 0.052 + side * 0.047 - up * 0.040
    rot = _turn(x, y, up)
    p.lathe([(0, 0), (0.026, 0), (0.031, 0.004), (0.033, 0.074), (0.0305, 0.076), (0.0285, 0.072), (0.028, 0.060), (0, 0.060)], foot, WHITE, 20, rot, OWN)
    p.lathe([(0, 0.0605), (0.0278, 0.0605)], foot, "#5b3a26", 20, rot)
    ring = [(0.031, 0.060), (0.050, 0.057), (0.055, 0.038), (0.049, 0.020), (0.031, 0.016)]
    p.tube([foot + side * a + up * h for a, h in ring], 0.0050, WHITE, 8, OWN)
    return p.rest()


def _paper(p, middle, right, up, w=0.25, h=0.165):
    """A task card: paper with a coloured edge and two lines of writing."""
    front = np.cross(right, up)
    rot = _turn(right, front * -1, up)
    p.box((w, 0.005, h), middle, WHITE, 0.0015, rot, 1)
    for x, z, a, b, color, mark in (
        (-w / 2 + 0.013, 0, 0.018, h - 0.012, WHITE, OWN),
        (0.012, h * 0.20, w * 0.66, 0.016, "#8a919c", 1),
        (-0.012, -h * 0.02, w * 0.47, 0.012, "#c2c7cf", 1),
    ):
        p.box((a, 0.0012, b), middle + right * x + up * z + front * 0.0030, color, 0, rot, mark=mark)
    dot = middle + right * (w / 2 - 0.030) - up * (h / 2 - 0.030) + front * 0.0030
    p.lathe([(0.014, 0), (0.014, 0.001), (0, 0.001)], dot, WHITE, 16, _turn(right, up, front), OWN)


def card():
    """Held in front of the chest with both hands."""
    p = Held("hand_card", motion.pose(**motion._card_hands()))
    turns, _ = motion.solve(motion.pose())
    chest = turns["chest"]
    middle = JOINT["chest"] + chest @ (motion.CARD - JOINT["chest"]) + np.array([0, 0.012, 0.028])
    up = norm(np.array([0, 0.34, 1.0]))
    _paper(p, middle, np.array([1.0, 0, 0]), up)
    return p.rest()


def card_up():
    """Held against the board with one hand."""
    p = Held("hand_card_up", motion.pin(0.52))
    tip = p.wrist + p.along * 0.098
    _paper(p, np.array([tip[0] - 0.005, tip[1] - 0.018, tip[2] + 0.045]), np.array([-1.0, 0, 0]), np.array([0, 0, 1.0]))
    return p.rest()


def marker():
    p = Held("hand_marker", motion.write(0.2))
    grip = p.wrist + p.along * 0.070 + p.palm * 0.026 + p.thumb * 0.014
    to = np.array([grip[0] + 0.010, -0.462, grip[2] + 0.018])
    d = norm(to - grip)
    p.tube([to - d * 0.128, to - d * 0.022], 0.0085, WHITE, 10)
    p.tube([to - d * 0.128, to - d * 0.092], 0.0092, COAL, 10, OWN)
    p.tube([to - d * 0.022, to - d * 0.006], 0.0052, STEEL, 8)
    p.tube([to - d * 0.006, to], 0.0030, COAL, 6)
    return p.rest()


def phone():
    p = Held("hand_phone", motion.relax(0.0))
    out = norm(p.palm)
    up = norm(p.along)
    right = np.cross(up, out)
    middle = p.wrist + p.along * 0.078 + out * 0.024
    rot = _turn(right, -out, up)
    p.box((0.066, 0.008, 0.132), middle, COAL, 0.0035, rot, 2)
    p.box((0.058, 0.0012, 0.120), middle + out * 0.0045, "#a8cdf5", 0, rot)
    p.box((0.044, 0.0008, 0.030), middle + out * 0.0052 + up * 0.032, WHITE, 0, rot)
    p.box((0.044, 0.0008, 0.012), middle + out * 0.0052 + up * 0.004, WHITE, 0, rot)
    return p.rest()


ALL = [mug, card, card_up, marker, phone]
