"""Quantise each district to its own 256 by 256 north-up diagram."""
import math

from shapely import make_valid
from shapely.affinity import affine_transform
from shapely.geometry import Polygon, shape
from shapely.ops import unary_union


def polygons(obj):
    if obj.geom_type == "Polygon":
        yield obj
    elif hasattr(obj, "geoms"):
        for part in obj.geoms:
            yield from polygons(part)


def decode(coords):
    return Polygon(list(zip(coords[::2], coords[1::2])))


def pack_ring(ring):
    data = [(round(x), round(y)) for x, y in list(ring.coords)[:-1]]
    data = [xy for i, xy in enumerate(data) if xy != data[i - 1]]
    return bytes(n for xy in data for n in xy)


def candidate(geometry, tolerance):
    # The browser fills the combined path with the even-odd rule. Test
    # precisely the same rule after quantisation, including internal holes.
    rendered, paths = Polygon(), []
    for part in polygons(geometry.simplify(tolerance, preserve_topology=False)):
        if part.area < 12:
            continue
        for line in (part.exterior, *part.interiors):
            ring = pack_ring(line)
            if len(ring) < 6:
                continue
            poly = decode(ring)
            if poly.area < 10:
                continue
            rendered = rendered.symmetric_difference(make_valid(poly))
            paths.append(ring)
    loss = geometry.symmetric_difference(rendered).area / geometry.area
    return paths, loss


def simplify(raw):
    obj = unary_union(list(polygons(make_valid(shape(raw)))))
    if obj.is_empty or obj.area <= 0 or not obj.is_valid:
        raise ValueError("Invalid source geometry")
    a, b, x, y = obj.bounds
    lng, lat = obj.centroid.coords[0]
    cos = math.cos(math.radians(lat))
    s = 253 / max((x - a) * cos, y - b)
    projected = affine_transform(obj, [s * cos, 0, 0, -s,
                                       127.5 - s * cos * (x + a) / 2,
                                       127.5 + s * (y + b) / 2])
    best = None
    for tolerance in (4, 3.2, 2.4, 1.8, 1.35, 1, .7, .45, .2):
        paths, loss = candidate(projected, tolerance)
        if paths and (not best or loss < best[1]):
            best = paths, loss
        if loss < .08:
            break
    if best is None or best[1] > .125:
        raise ValueError(f"Unrepresentative boundary near {lng:.4f}, {lat:.4f}")
    return [round(lng, 5), round(lat, 5)], *best
