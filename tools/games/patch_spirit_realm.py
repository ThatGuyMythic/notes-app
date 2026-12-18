# Builds public/games/spirit-realm/assets/game.js from The Spirit Realm's original built bundle
# (only the compiled game was available, not its source), with Kitt's changes:
#   - pictures are .webp (shrunk for display)
#   - 2d6 fixed (it rolled 1-11; now each die is 1-6)
#   - the dice are shown rolling (kitt-dice.js) before the token moves, and the token hops
# Usage: python3 tools/games/patch_spirit_realm.py <original index-*.js>
import sys, pathlib
src = pathlib.Path(sys.argv[1]).read_text()
out = pathlib.Path(__file__).resolve().parents[2] / 'public/games/spirit-realm/assets/game.js'

def swap(s, old, new, count=1):
    n = s.count(old)
    if n != count:
        sys.exit(f'expected {count} of {old[:60]!r}, found {n}')
    return s.replace(old, new)

js = src.replace('.png', '.webp').replace('//i.imgur.com/abc.webp', '//i.imgur.com/abc.png')
# two real dice, remembered for the animation
js = swap(js,
  'const S=1+Math.floor(Math.random()*6)+Math.floor(Math.random()*6),',
  'const __d=window.__nextDice||[1+Math.floor(Math.random()*6),1+Math.floor(Math.random()*6)],S=(window.__nextDice=null,window.__lastDice=__d)[0]+__d[1],')
# roll: the dice are thrown first; the roll itself (move, fights, events) happens once they land
js = swap(js,
  'function Ue(){if(te||d||h||u)return;const Y=s.position;le(!0);const{roll:J,tile:Me,teleported:p}=m();me(J),qe(Y,Me),setTimeout(()=>{le(!1),p&&L(!0)},600)}',
  'function Ue(){if(te||d||h||u)return;const Y=s.position;le(!0);const __d=[1+Math.floor(Math.random()*6),1+Math.floor(Math.random()*6)],__go=()=>{window.__nextDice=__d;const{roll:J,tile:Me,teleported:p}=m();me(J),qe(Y,Me),setTimeout(()=>{le(!1),p&&L(!0)},600)};window.__kittRoll?window.__kittRoll(__d,__go):__go()}')
# mark the board so the dice can land on it
js = swap(js, 'a.jsxs("div",{style:{position:"relative",width:Lo,height:Lo,flexShrink:0,marginTop:4}',
  'a.jsxs("div",{id:"kitt-board",style:{position:"relative",width:Lo,height:Lo,flexShrink:0,marginTop:4}')
# the old number under the board no longer flickers (the dice do that now); it shows the total once they land
js = swap(js, 'a.jsx(Np,{value:re,rolling:te})', 'a.jsx(Np,{value:re,rolling:!1})', 2)
# the token hops on every step (a new key each tile replays the hop)
js = swap(js,
  'a.jsx("div",{style:{position:"absolute",left:je.col*Tt+Tt/2-8,top:je.row*Tt+Tt/2-12,zIndex:10,pointerEvents:"none"}',
  'a.jsx("div",{key:"tok"+je.col+"_"+je.row,className:"kitt-token",style:{position:"absolute",left:je.col*Tt+Tt/2-8,top:je.row*Tt+Tt/2-12,zIndex:10,pointerEvents:"none"}')
out.write_text(js)
print('wrote', out)
