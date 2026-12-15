import pathlib

p = pathlib.Path('metroView.js')
t = p.read_text(encoding='utf-8')

# Replace the name fallback - use p.id only if it's a non-empty, non-hex string
old = '    const name = p.station_label || p.label || (waypoint ? \\'\\' : id);'

# Better: fall through to a default label rather than raw id
new = '    const name = p.station_label || p.label || \\'Stop\\';'

assert old in t, 'old not found'
t = t.replace(old, new, 1)
p.write_text(t, encoding='utf-8')
print('Fixed name fallback to default "Stop"')
