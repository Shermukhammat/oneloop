"""Soft shapes for the office: signed distances, a mesher and ambient occlusion.

Every shape is a function of an (n, 3) array of points that returns n distances in metres,
negative inside. Blender's Z is up and people face -Y.
"""

import numpy as np


def length(v):
    return np.sqrt(np.einsum("...i,...i->...", v, v))


def ellipsoid(p, c, r):
    q = p - np.asarray(c)
    r = np.asarray(r, float)
    k0 = length(q / r)
    k1 = length(q / (r * r))
    return np.where(k1 > 1e-9, k0 * (k0 - 1.0) / np.maximum(k1, 1e-9), -r.min())


def capsule(p, a, b, ra, rb=None):
    """A tube from a to b whose radius goes from ra to rb."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    rb = ra if rb is None else rb
    ab = b - a
    t = np.clip((p - a) @ ab / (ab @ ab), 0.0, 1.0)
    return length(p - a - t[:, None] * ab) - (ra + (rb - ra) * t)


def chain(p, points, radii):
    """One smooth tube through several points."""
    d = capsule(p, points[0], points[1], radii[0], radii[1])
    for i in range(1, len(points) - 1):
        d = np.minimum(d, capsule(p, points[i], points[i + 1], radii[i], radii[i + 1]))
    return d


def box(p, c, half, r=0.0, axes=None):
    """A box with rounded edges; axes holds its three directions as rows."""
    q = p - np.asarray(c)
    if axes is not None:
        q = q @ np.asarray(axes, float).T
    q = np.abs(q) - (np.asarray(half, float) - r)
    return length(np.maximum(q, 0.0)) + np.minimum(q.max(axis=1), 0.0) - r


def plane(p, c, n):
    """Everything behind the plane through c with the outward direction n."""
    n = np.asarray(n, float)
    return (p - np.asarray(c)) @ (n / np.linalg.norm(n))


def ring(p, c, n, radius, r, squash=(1.0, 1.0)):
    """A torus around the axis n; squash scales it along X and Y before measuring."""
    q = (p - np.asarray(c)) / np.array([squash[0], squash[1], 1.0])
    n = np.asarray(n, float) / np.linalg.norm(n)
    h = q @ n
    side = length(q - h[:, None] * n) - radius
    return np.sqrt(h * h + side * side) - r


def join(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b * (1 - h) + a * h - k * h * (1 - h)


def cut(a, b, k=0.004):
    """a without b, with a rounded edge."""
    return -join(-a, b, k)


def clip(a, b, k=0.004):
    """Only the part of a that is inside b."""
    return -join(-a, -b, k)


def gradient(f, p, e=0.0008):
    g = np.empty_like(p)
    for i in range(3):
        d = np.zeros(3)
        d[i] = e
        g[:, i] = f(p + d) - f(p - d)
    return g / (2 * e)


def normals(f, p):
    g = gradient(f, p)
    return g / np.maximum(length(g), 1e-9)[:, None]


def mesh(f, lo, hi, h, relax=6):
    """Quads on the surface of f inside the box lo..hi, one vertex per crossed cell (surface nets)."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    n = np.ceil((hi - lo) / h).astype(int) + 1
    axes = [lo[i] + h * np.arange(n[i]) for i in range(3)]
    grid = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
    v = np.concatenate([f(part) for part in np.array_split(grid, max(1, len(grid) // 400_000))])
    v = v.reshape(n)
    corners = np.array([[i, j, k] for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    nc = n - 1

    def at(a):
        i, j, k = corners[a]
        return v[i : i + nc[0], j : j + nc[1], k : k + nc[2]]

    acc, count = np.zeros((*nc, 3)), np.zeros(nc)
    for a in range(8):
        for b in range(a + 1, 8):
            if np.abs(corners[a] - corners[b]).sum() != 1:
                continue
            va, vb = at(a), at(b)
            crossed = (va < 0) != (vb < 0)
            t = np.where(crossed, va / np.where(crossed, va - vb, 1.0), 0.0)
            acc += crossed[..., None] * (corners[a] + t[..., None] * (corners[b] - corners[a]))
            count += crossed
    active = count > 0
    index = np.full(nc, -1)
    index[active] = np.arange(active.sum())
    points = lo + h * (np.argwhere(active) + acc[active] / count[active][:, None])

    inside = v < 0
    quads = []
    for ax in range(3):
        u, w = (ax + 1) % 3, (ax + 2) % 3
        start = [slice(1, -1)] * 3
        start[ax] = slice(0, -1)
        end = list(start)
        end[ax] = slice(1, None)
        s0, s1 = inside[tuple(start)], inside[tuple(end)]
        where = np.argwhere(s0 != s1)
        if not len(where):
            continue
        outward = s0[tuple(where.T)]
        cell = where.copy()
        cell[:, u] += 1
        cell[:, w] += 1
        ring4 = []
        for du, dw in ((-1, -1), (0, -1), (0, 0), (-1, 0)):
            c = cell.copy()
            c[:, u] += du
            c[:, w] += dw
            ring4.append(index[tuple(c.T)])
        q = np.stack(ring4, 1)
        q[~outward] = q[~outward][:, ::-1]
        quads.append(q)
    quads = np.concatenate(quads)
    quads = quads[(quads >= 0).all(axis=1)]

    def project(p):
        for _ in range(2):
            g = gradient(f, p)
            p = p - (f(p) / np.maximum(np.einsum("ij,ij->i", g, g), 0.05))[:, None] * g
        return p

    points = project(points)
    edges = np.concatenate([quads[:, [i, (i + 1) % 4]] for i in range(4)])
    for _ in range(relax):
        total, count = np.zeros_like(points), np.zeros(len(points))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(total, edges[:, a], points[edges[:, b]])
            np.add.at(count, edges[:, a], 1)
        move = total / np.maximum(count, 1)[:, None] - points
        nrm = normals(f, points)
        move -= np.einsum("ij,ij->i", move, nrm)[:, None] * nrm
        points = project(points + 0.5 * move)
    return points, quads


def occlusion(f, p, n, reach=0.09, strength=1.15):
    """How open each point is, 1 = fully open, from distances along its normal."""
    total, weight, norm = np.zeros(len(p)), 1.0, 0.0
    for i in range(1, 6):
        d = reach * i / 5
        total += weight * np.clip(d - f(p + n * d), 0.0, None) / d
        norm += weight
        weight *= 0.75
    return np.clip(1.0 - strength * total / norm, 0.0, 1.0)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)
