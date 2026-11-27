#!/usr/bin/env python3
"""Read non-secret Bud test status from the disposable emulator only."""
import json, subprocess, xml.etree.ElementTree as ET
from pathlib import Path
root=Path(__file__).resolve().parent.parent
def adb(*args):
    return subprocess.check_output(['sh',str(root/'scripts/android-env.sh'),'adb','-s','emulator-5554',*args],text=True)
model=adb('shell','getprop','ro.product.model').strip()
if 'sdk_gphone' not in model: raise SystemExit('This helper is restricted to the test emulator.')
prefs=ET.fromstring(adb('shell','run-as','dev.bud.app','cat','shared_prefs/bud.xml'))
values={item.get('name'):item.text if item.tag=='string' else item.get('value') for item in prefs}
cache=json.loads(adb('shell','run-as','dev.bud.app','cat','files/schedules.json'))
print(json.dumps({'deviceId':values.get('deviceId'),'status':values.get('status'),
    'pushRegistered':bool(values.get('pushToken')),'lastPushReceivedAt':values.get('lastPushReceivedAt'),
    'version':cache.get('version'),'sessions':[{'id':s['id'],'startsAt':s['startsAt'],'endsAt':s['endsAt']} for s in cache.get('sessions',[])]},indent=2))
