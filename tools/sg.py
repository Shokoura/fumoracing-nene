"""Scene graph reader for Unity bundles (UnityPy)."""
import numpy as np, os, collections
from usc import *

def quat_to_mat(q):
    x,y,z,w=q
    n=x*x+y*y+z*z+w*w
    if n<1e-12: return np.eye(3)
    s=2.0/n
    return np.array([[1-s*(y*y+z*z), s*(x*y-z*w), s*(x*z+y*w)],
                     [s*(x*y+z*w), 1-s*(x*x+z*z), s*(y*z-x*w)],
                     [s*(x*z-y*w), s*(y*z+x*w), 1-s*(x*x+y*y)]])
def trs(p,q,s):
    m=np.eye(4); R=quat_to_mat(q)
    m[:3,:3]=R*np.array(s)[None,:]
    m[:3,3]=p
    return m

class Scene:
    def __init__(self, bf, sf):
        self.bf=bf; self.sf=sf
        self.objs=sf.objects
        self.go={}   # pid -> dict(name, layer, active, comps[(type,pid)])
        self.tf={}   # transform pid -> dict(go, father, p,q,s)
        self.go_tf={}
        for pid,o in self.objs.items():
            t=o.type.name
            if t=='GameObject':
                d=o.read_typetree()
                self.go[pid]=dict(name=d['m_Name'],layer=d['m_Layer'],active=d['m_IsActive'],
                    comps=[c['component']['m_PathID'] for c in d['m_Component']])
            elif t in('Transform','RectTransform'):
                d=o.read_typetree()
                lp=d['m_LocalPosition'];lr=d['m_LocalRotation'];ls=d['m_LocalScale']
                self.tf[pid]=dict(go=d['m_GameObject']['m_PathID'],father=d['m_Father']['m_PathID'],
                    p=(lp['x'],lp['y'],lp['z']),q=(lr['x'],lr['y'],lr['z'],lr['w']),s=(ls['x'],ls['y'],ls['z']),
                    children=[c['m_PathID'] for c in d['m_Children']])
                self.go_tf[d['m_GameObject']['m_PathID']]=pid
        self._wm={}
    def world(self,tpid):
        if tpid in self._wm: return self._wm[tpid]
        t=self.tf[tpid]
        m=trs(t['p'],t['q'],t['s'])
        if t['father'] and t['father'] in self.tf:
            m=self.world(t['father'])@m
        self._wm[tpid]=m
        return m
    def go_world(self,gpid): return self.world(self.go_tf[gpid])
    def active_in_hierarchy(self,gpid):
        tp=self.go_tf.get(gpid)
        while tp:
            t=self.tf[tp]
            g=self.go.get(t['go'])
            if g and not g['active']: return False
            tp=t['father'] if t['father'] in self.tf else 0
        return True
    def path(self,gpid):
        names=[];tp=self.go_tf.get(gpid)
        while tp:
            t=self.tf[tp];names.append(self.go[t['go']]['name']);tp=t['father'] if t['father'] in self.tf else 0
        return '/'.join(reversed(names))
    def comp(self,gpid,typ):
        for cp in self.go[gpid]['comps']:
            o=self.objs.get(cp)
            if o and o.type.name==typ: return cp,o
        return None,None
    def pptr(self,p):
        return resolve(self.sf,self.bf,p['m_FileID'],p['m_PathID'])
