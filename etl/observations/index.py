"""Persistent, single-writer price observations. Vector search proposes, facts can reject."""

from uuid import NAMESPACE_URL, uuid5

from qdrant_client import QdrantClient, models

from source import PLACES, digest

DAY = 86400
LIFETIME = 30 * DAY
NAME = "peycheff_imot_2_room_v1"


def point_id(key):
    return str(uuid5(NAMESPACE_URL, "peycheff.com/observation/" + key))


def vector(ad):
    # Exclude price from similarity. Two different asks can describe one property.
    return [ad.area / 1000, ad.floor, ad.levels / 3, ad.status * 2,
            (ad.vintage - 2000) / 10 if ad.vintage else -12]


def exact(field, value):
    return models.FieldCondition(key=field, match=models.MatchValue(value=value))


def since(t):
    return models.FieldCondition(key="seen", range=models.Range(gte=t))


def possible(a, b):
    return bool(a.item != b.item and a.city == b.city and a.zone and a.zone == b.zone
                and a.floor and a.floor == b.floor and a.levels and a.levels == b.levels
                and a.status and a.status == b.status and (not a.vintage or not b.vintage or a.vintage == b.vintage)
                and abs(a.area - b.area) <= 100)


def payload(ad, at, previous):
    # A reassigned ad ID or different area starts a separate series.
    shape = digest(repr(ad.geometry()))
    history = []
    if previous and previous["shape"] == shape:
        history = [pair for pair in previous["history"] if pair[0] >= at - LIFETIME]
    if not history or history[-1][1] != ad.price:
        history.append([at, ad.price])
    else:
        history[-1] = [at, ad.price]
    return {"key": ad.key, "city": ad.city, "zone": ad.zone, "shape": shape,
            "history": history[-31:], "seen": at, "price": ad.price}


class Ledger:
    def __init__(self, path):
        # Qdrant local mode takes an exclusive directory lock. No public socket.
        self.db = QdrantClient(path=str(path))
        if not self.db.collection_exists(NAME):
            self.db.create_collection(
                NAME, vectors_config=models.VectorParams(size=5, distance=models.Distance.EUCLID)
            )

    def close(self):
        self.db.close()

    def prune(self, at):
        old = models.FieldCondition(key="seen", range=models.Range(lt=at - LIFETIME))
        self.db.delete(NAME, models.Filter(must=[old]), wait=True)

    def fresh(self, city, at):
        if city not in PLACES:
            raise ValueError("unknown_city")
        recent = models.Filter(must=[exact("city", city), since(at - DAY + 1)])
        return self.db.count(NAME, count_filter=recent, exact=True).count > 0

    def observe(self, city, ads, at):
        if self.fresh(city, at):
            return {"status": "fresh"}
        if not 5 <= len(ads) <= 40 or len({a.key for a in ads}) != len(ads) or any(a.city != city for a in ads):
            return {"status": "incomplete"}
        old = {r.payload["key"]: r.payload for r in self.db.retrieve(
            NAME, [point_id(a.key) for a in ads], with_payload=True, with_vectors=False
        )}
        batch, changed = [], []
        for ad in ads:
            prior = old.get(ad.key)
            state = payload(ad, at, prior)
            batch.append(models.PointStruct(id=point_id(ad.key), payload=state, vector=vector(ad)))
            if prior and prior["price"] != ad.price and len(state["history"]) > 1:
                changed.append({"key": ad.key, "priorEur": prior["price"], "askEur": ad.price,
                                "changeEur": ad.price - prior["price"], "elapsedSeconds": at - prior["seen"]})
        self.db.upsert(NAME, batch, wait=True)
        return {"status": "observed", "count": len(batch), "changes": changed}

    def pairs(self, ads, at):
        # Only return pairs sighted in this response, even if yesterday's ad is nearby.
        current = {a.key: a for a in ads}
        sent = set()
        for a in ads:
            if not (a.floor and a.zone and a.status):
                continue
            result = self.db.query_points(
                NAME, query=vector(a), query_filter=models.Filter(must=[
                    exact("city", a.city), exact("zone", a.zone), exact("seen", at)
                ]), limit=40, with_payload=["key"], with_vectors=False,
            )
            for point in result.points:
                b = current.get(point.payload["key"])
                if not b or not possible(a, b):
                    continue
                ids = tuple(sorted([a.key, b.key]))
                if ids not in sent:
                    sent.add(ids)
                    yield tuple(sorted([a, b], key=lambda ad: (ad.price, ad.key)))
