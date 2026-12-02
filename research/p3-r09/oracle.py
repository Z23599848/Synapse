# Independent, optional NumPy oracle used locally to calculate golden.json.
# No repository package dependency or CI installation.
import json
import numpy as np

D, E, H, K, I = 8, 32, 2, 4, 16
def w(r,c):
    return ((np.arange(r*c)%7-3)/64).reshape(r,c)
emb=w(E,D)
keys=[[],[]]
vals=[[],[]]
def norm(x):
    return x/np.sqrt(np.mean(x*x)+1e-5)
def rope(x,pos):
    x=x.copy().reshape(-1,4)
    a=x[:,:2].copy()
    b=x[:,2:].copy()
    ang=pos*np.array([1.,.01])
    x[:,:2]=a*np.cos(ang)-b*np.sin(ang)
    x[:,2:]=b*np.cos(ang)+a*np.sin(ang)
    return x.ravel()
tokens=[1,4,2]
logits=[]
for pos,t in enumerate(tokens):
    x=emb[t].copy()
    for l in range(2):
        y=norm(x)
        q=rope(w(D,D)@y,pos)
        k=rope(w(K,D)@y,pos)
        v=w(K,D)@y
        keys[l].append(k)
        vals[l].append(v)
        a=[]
        for head in range(H):
            scores=np.array(keys[l])@q[head*4:head*4+4]/2
            p=np.exp(scores-scores.max())
            p/=p.sum()
            a.extend(p@np.array(vals[l]))
        x=x+w(D,D)@a
        y=norm(x)
        g=w(I,D)@y
        u=w(I,D)@y
        x=x+w(D,I)@(g/(1+np.exp(-g))*u)
    logits.append([round(float(z),12) for z in emb@norm(x)])
print(json.dumps({"tokens":tokens,"logits":logits}))
