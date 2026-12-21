"""Join the heard keypad events to the same MCP route as the buyer."""
import json
import sys
from pathlib import Path
from loopback import rehearse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from quote import keypad, read_price

digits = rehearse(sys.argv[1], Path(sys.argv[2]).read_bytes())
facts = keypad("gr-athens", digits)
for bad in ["159000*80", "12*80#", "159000*0#", "159000*80##", "159000*80#00", "159000*8A#"]:
    try:
        keypad("gr-athens", bad)
    except ValueError:
        pass
    else:
        raise AssertionError("Invalid input accepted")
reading = read_price(facts, sys.argv[3])
assert reading["estimatedTotalEur"] == 167619
assert reading["askingPerSqm"] == 1988
assert reading["kind"] == "transfer" and not reading["titleVerified"] and not reading["contactAuthorized"]
print(json.dumps(reading))
