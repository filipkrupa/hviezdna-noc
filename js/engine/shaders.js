// All GLSL of the paint engine. Pass order and targets: see index.js. Category order: contract.js CAT.
import { H, VQ } from './gl.js';
const LUM = 'const vec3 LU=vec3(.3,.59,.11);\n';

/* Category lookup: S0,S1,S2 = 12 refined masks, X = (lit, inverse depth, height above ground, OTHER) */
const CATS = `uniform sampler2D S0,S1,S2,X;uniform vec4 cA[13],cB[13];
int catOf(vec4 a,vec4 b,vec4 c,vec4 x,out float m){int k=12;m=x.a;
for(int i=0;i<4;i++){if(a[i]>m){m=a[i];k=i;}if(b[i]>m){m=b[i];k=4+i;}if(c[i]>m){m=c[i];k=8+i;}}return k;}
int catAt(vec2 u,out float m,out vec4 x){x=textureLod(X,u,0.);return catOf(textureLod(S0,u,0.),textureLod(S1,u,0.),textureLod(S2,u,0.),x,m);}
`;

/* Colour. cA = (dir, len, wid, keepHue), cB = (outline, relief, move, maxLayer + 8*altCue). Palette row k = base ramp, 13+k = alt. */
const GRADE = `uniform sampler2D Pal;uniform vec2 lev;uniform float pal,night,aerial,swirl;uniform vec3 farT;
const vec3 PG[8]=vec3[8](vec3(.949,.784,.227),vec3(.788,.541,.180),vec3(.851,.282,.169),vec3(.659,.196,.290),vec3(.184,.620,.384),vec3(.114,.416,.333),vec3(.173,.376,.690),vec3(.102,.184,.455));
vec3 ramp(int row,float x){return textureLod(Pal,vec2((clamp(x,0.,1.)*4.+.5)/5.,(float(row)+.5)/26.),0.).rgb;}
vec3 pigment(vec3 s,float L){ // scene hue pulled softly to the nearest Van Gogh pigments, value from L
vec3 c=s-dot(s,LU);float n=length(c)+1e-4;vec3 d=c/n,a=vec3(0);float w=0.;
for(int i=0;i<8;i++){vec3 q=PG[i]-dot(PG[i],LU);float k=exp(7.*dot(d,normalize(q)));a+=k*PG[i];w+=k;}a/=w;
vec3 own=clamp(dot(s,LU)+c*1.9,0.,1.);a=mix(a,own,.5);
float la=dot(a,LU),t=L/max(la,.05);
return t<1.?a*t+(1.-t)*vec3(.05,.06,.17):mix(a,vec3(1.,.97,.86),(L-la)/(1.-la+.02));}
vec3 grade(vec3 s,float mean,int k,vec4 x,vec4 m,float edge,vec2 r){ // mean = blurred luma around the stroke: local contrast
float y=dot(s,LU),l=clamp((y-lev.x)/(lev.y-lev.x),0.,1.);
vec3 orig=clamp(mix(vec3(y),s,1.35)*(l+.04)/(y+.04),0.,1.);
float mx=max(s.r,max(s.g,s.b)),mn=min(s.r,min(s.g,s.b)),is=1./(mx+.12);
float w=smoothstep(.06,.34,(s.r-s.b)*is),g=smoothstep(.02,.16,(s.g-max(s.r,s.b))*is);
bool sky=k<2||(k==12&&m.a>1.5);float ring=fract(m.a);
int cue=int(cB[k].w)/8;float fine=(k==9||k==10||k==7)?.5:1.;
float j=r.x-.5,L=l+j*(k==2||k==3?.34:k==5||k==4||k==6?.14:.22)*fine;
float lm=clamp((mean-lev.x)/(lev.y-lev.x),0.,1.);if(k==1)L=.86*smoothstep(.36,1.06,l)+(l-lm)*1.6+j*.16;
if(k==2||k==3)L+=(m.y-.5)*.15;if(k==5)L*=1.-.14*night;
if(!sky){L+=(l-lm)*(k==2?.9:.35+.45*night);if(k==2)L+=.16*(1.-smoothstep(.1,.5,lm));}
if(sky){float b=smoothstep(.2,1.,m.y);L=mix(L+(m.y-.5)*.22*swirl,.04+.2*l+.27*b+j*.22,night*min(1.,swirl*1.4));}
float q=0.;
if(cue==1){q=w*(1.-.8*g);if(k==3||k==2)q=smoothstep(.0,.14,(s.r-s.g)*is);}
if(cue==2)q=g;
if(cue==0){q=smoothstep(.5,.9,1.-x.g);}
if(cue==3){q=smoothstep(.5,.85,l)*(1.-.7*w);if(k==6)q=max(q,1.-smoothstep(-.06,.05,(s.r-s.b)*is));}
q*=1.-(k<2?.72:.6)*night;
if(k==7){q=x.r*night;L=mix(L,.42+.55*L+j*.2,q);}
if(k==9)L=mix(L,sqrt(max(L,0.)),.5);
vec3 c=mix(ramp(k,L),ramp(13+k,L),q);
float sat=(mx-mn)/(mx+.05);
c=mix(c,pigment(s,L),cA[k].w*smoothstep(.06,.3,sat)*(1.-.8*night));
// walls and pavements lit by street lamps glow ochre against the blue night (Cafe Terrace at Night)
if(!sky&&k!=7&&night>.01){float lamp=night*w*(k==2||k==3?.45:k==9||k==10?.7:.88)*(r.y>.80&&r.y<.90?.25:1.);
float t=clamp(l*1.02+j*.2+(l-lm)*.35+.02,0.,1.)*4.;vec3 o=mix(vec3(.10,.08,.17),vec3(.38,.21,.17),clamp(t,0.,1.));o=mix(o,vec3(.74,.46,.18),clamp(t-1.,0.,1.));o=mix(o,vec3(.94,.74,.28),clamp(t-2.,0.,1.));o=mix(o,vec3(.99,.94,.72),clamp(t-3.,0.,1.));c=mix(c,o,lamp);}
if(sky){if(r.y>.9)c=mix(c,ramp(k,L+.22),.7);if(r.y<.07&&night>.3)c=mix(c,vec3(.36,.56,.42),.45);}
else if(k==5){if(r.y>.86)c=mix(c,vec3(.38,.45,.78)*(.55+L),.35);}else if(r.y>.925&&k!=7)c=mix(c,ramp(13+k,L+.06),.4*(1.-q)*fine);
if((k==2||k==3)&&r.y>.79&&r.y<.925)c=mix(c,vec3(.12,.43,.38)*(.5+L)*mix(1.,.6,night),.5);
if((k==2||k==3)&&r.y<.12&&L<.5)c=mix(c,vec3(.20,.27,.52)*(.6+L)*mix(1.,.6,night),.45);
if(k==5&&night>.3&&r.y<.06&&L>.5)c=mix(c,vec3(.94,.72,.35),.5*night);
else if(!sky&&k!=7&&r.y<.08&&L>.4)c=mix(c,q>.5?ramp(k,L+.1):ramp(13+k,L+.12),.3*fine*(sky?.6-.6*night:1.));
if(k>1){float f=1.-x.g;c=mix(c,farT*(.55+.75*L),f*f*aerial);}
c=mix(orig*mix(1.,.6,night),c,pal);
float G=k==7?0.:m.x*(sky?1.:.75);float Gj=G+j*.22*step(.02,G)+(ring-.5)*.2;vec3 cy=vec3(.49,.71,.80);
vec3 hc=mix(mix(vec3(.17,.38,.69),cy,ring*.5+.3+j*.4),mix(vec3(.72,.83,.60),vec3(.97,.77,.22),smoothstep(.48,.66,Gj)),smoothstep(.2,.42,Gj));
hc=mix(hc,vec3(1.,.95,.70),smoothstep(.78,.92,Gj));hc*=.84+.2*ring;if(!sky)hc=mix(vec3(.80,.42,.16),vec3(.99,.80,.36),smoothstep(.1,.5,Gj)+j*.5);
c=mix(c,hc,smoothstep(.02,.34,Gj)*(sky?.9:.65)*step(.005,G));
if(sky)c=mix(c,vec3(.97,.60,.07)+vec3(.02,.2,.1)*j,smoothstep(.2,.7,m.z));
return clamp(c,0.,1.);}
`;

const FS = {
scene: `uniform sampler2D A;uniform vec4 fit;in vec2 uv;out vec4 o;void main(){o=vec4(texture(A,(uv-.5)*fit.xy+.5).rgb,1);}`,
tensor: `uniform sampler2D A;uniform vec2 px;uniform float lod;in vec2 uv;out vec4 o;
float L(vec2 d){return sqrt(dot(textureLod(A,uv+d*px,lod).rgb,LU));}
void main(){float a=L(vec2(-1,-1)),b=L(vec2(0,-1)),c=L(vec2(1,-1)),d=L(vec2(-1,0)),e=L(vec2(1,0)),f=L(vec2(-1,1)),g=L(vec2(0,1)),h=L(vec2(1,1));
vec2 G=vec2(c+2.*e+h-a-2.*d-f,f+2.*g+h-a-2.*b-c)*.5;float m=length(G)+1e-5;
vec2 v=vec2(G.x*G.x-G.y*G.y,2.*G.x*G.y)/m;o=vec4(clamp(v,-1.,1.)*.5+.5,min(m,1.),1);}`,
blur: `uniform sampler2D A,B;uniform vec2 d,shift;uniform float keep;in vec2 uv;out vec4 o;void main(){vec4 s=vec4(0);float w=0.;
for(int i=-5;i<=5;i++){float k=exp(-float(i*i)/10.);s+=k*texture(A,uv+float(i)*d);w+=k;}s/=w;
vec2 q=uv-shift;float k=(q==clamp(q,0.,1.))?keep:0.;o=mix(s,texture(B,q),k);}`,

/* Joint-bilateral upsample of the 64x64 masks + derived CLOUD / WINDOW / DOOR (tools/refine_proto.py), then sharpened and
   blended with the reprojected history. Mask textures are stored top row first. */
refine: `uniform sampler2D C,G0,G1,G2,Ge,H0,H1,H2,H3;uniform vec2 off,shift;uniform float synth;uniform vec2 pan,up;uniform float keep,has,lod0,lodG,l1,l2;uniform vec2 view;
in vec2 uv;layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;layout(location=2)out vec4 o2;layout(location=3)out vec4 o3;
float Y(vec2 q,float l){return dot(textureLod(C,q,l).rgb,LU);}
float YB(vec2 q,float l){vec2 e=exp2(l)*.5/vec2(textureSize(C,0));return .25*(Y(q+e,l-1.)+Y(q-e,l-1.)+Y(q+vec2(e.x,-e.y),l-1.)+Y(q+vec2(-e.x,e.y),l-1.));}
void main(){
if(has<.5){o0=o1=o2=vec4(0);o3=vec4(0,.5,0,1);return;}
vec3 rgb=textureLod(C,uv,lod0).rgb;vec2 su=uv-off,f=vec2(su.x,1.-su.y)*64.-.5,c=floor(f+.5);
vec4 a=vec4(0),b=a,d=a;float W=0.;
for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 i=clamp(c+vec2(x,y),0.,63.);ivec2 t=ivec2(i);vec2 e=(i+.5)/64.;
vec3 dc=textureLod(C,vec2(e.x,1.-e.y)+off,lodG).rgb-rgb;vec2 ds=i-f;
float w=exp(-dot(ds,ds)/1.2-dot(dc,dc)*60.)+1e-4;a+=w*texelFetch(G0,t,0);b+=w*texelFetch(G1,t,0);d+=w*texelFetch(G2,t,0);W+=w;}
a/=W;b/=W;d/=W;
vec2 ou=max(max(-su,su-1.),0.)*view;float in_=1.-smoothstep(.12,.3,max(ou.x,ou.y));a*=in_;b*=in_;d*=in_;
vec4 ge=texture(Ge,vec2(su.x,1.-su.y));
float y0=dot(rgb,LU),mx=max(rgb.r,max(rgb.g,rgb.b)),mn=min(rgb.r,min(rgb.g,rgb.b)),sat=(mx-mn)/(mx+.05);
float cl=max(1.-smoothstep(.14,.34,sat),smoothstep(-.02,.10,rgb.r-rgb.b))*smoothstep(.16,.32,y0);
vec2 ws=uv*view-pan;cl*=1.-.9*smoothstep(.88,.97,y0)*smoothstep(-.15,.45,sin(ws.x*3.7+1.9*sin(ws.y*3.1))*sin(ws.y*6.1+1.3*sin(ws.x*2.3)+.8)); // blown-out sky: open blue between the clouds
a.g=a.r*cl;a.r-=a.g;
float s1=YB(uv,l1),s2=YB(uv,l2),B=b.b,bb=smoothstep(.5,.8,B);
float dark=smoothstep(.05,.15,s2-s1),lit=smoothstep(.10,.24,s1-s2)*(1.-smoothstep(.2,.45,s2));
float op=clamp(max(dark,lit),0.,1.)*bb,door=1.-smoothstep(.07,.14,ge.g);
d.r=max(d.r,B*op*door);b.a=max(b.a,B*op*(1.-door));b.b=B*(1.-op);
float ot=clamp(1.-dot(a,vec4(1))-dot(b,vec4(1))-dot(d,vec4(1)),0.,1.);
a*=a;b*=b;d*=d;ot*=ot;float s=dot(a,vec4(1))+dot(b,vec4(1))+dot(d,vec4(1))+ot+1e-5; // sharpen: same argmax, crisper borders
a/=s;b/=s;d/=s;ot/=s;
if(synth>.01&&b.a>.2){ // daylight scene painted as night: light compact openings only: wall on (nearly) all sides, no direction in which the dark runs on
float v[24],yc=Y(uv,l1),hi=yc+.12,both=0.,wall=0.;vec2 bx=vec2(up.y,-up.x);
for(int i=0;i<24;i++){float a=float(i)*.2618;vec2 e=(cos(a)*up*1.25+sin(a)*bx)*.06/view,q0=su+e;v[i]=Y(uv+e,l1);hi=max(hi,v[i]);wall+=smoothstep(.45,.7,texture(G1,vec2(q0.x,1.-q0.y)).b);}
for(int i=0;i<12;i++){float m0=max((hi-yc)*.28,1e-3);both=max(both,(1.-smoothstep(m0,m0*2.2,v[i]-yc))*(1.-smoothstep(m0,m0*2.2,v[i+12]-yc)));}
vec2 w=uv*view-pan;float n=.5+.5*sin(w.x*31.+3.*sin(w.y*19.))*sin(w.y*23.+w.x*7.);
lit=max(lit,dark*smoothstep(17.,22.,wall)*(1.-smoothstep(.15,.5,both))*smoothstep(.12,.3,n)*synth);}
vec2 q=uv-shift;float k=(q==clamp(q,0.,1.))?keep:0.;
o0=mix(a,texture(H0,q),k);o1=mix(b,texture(H1,q),k);o2=mix(d,texture(H2,q),k);o3=mix(vec4(lit*bb,ge.r,ge.g,ot),texture(H3,q),k);}`,

/* Stroke direction + sky weight + edge, and the glow / wave band / moon / ring marks. */
flow: CATS + `uniform sampler2D T,W,C;uniform vec2 view,pan,up;uniform float swirl,time,night,move,has,cl;uniform vec4 V[4];uniform vec4 St[16];uniform int nS;
in vec2 uv;layout(location=0)out vec4 o;layout(location=1)out vec4 m;
vec2 unit(vec2 v){return v/(length(v)+1e-5);}
// atan(0,0) is undefined in GLSL: Apple GPUs return NaN (black squares in a blown-out, perfectly flat sky)
float ang(vec2 v){return abs(v.x)+abs(v.y)<1e-5?0.:atan(v.y,v.x);}
vec2 al(vec2 a,vec2 b){return dot(a,b)<0.?-a:a;}
void main(){vec2 p=uv*view,w=p-pan;vec4 t=texture(T,uv);vec2 v=t.xy*2.-1.;float g=t.z;
float an=.5*ang(v)+1.5707963;vec2 e=vec2(cos(an),sin(an));
float mk;vec4 x;int k=catAt(uv,mk,x);int mode=int(cA[k].x+.5);vec2 s01=texture(S0,uv).rg;float sky=s01.r+s01.g;
if(has<.5){ // no masks: v1's guess, calm cool areas in the upper part are sky
vec3 col=texture(C,uv).rgb;float warm=clamp((col.r-col.b)*3.2-.45,0.,1.),grn=clamp((col.g-max(col.r,col.b))*7.,0.,1.);
float calm=1.-smoothstep(.022,.085,mix(texture(W,uv).z,g,.35));
for(int i=0;i<8;i++){float a=float(i)*.785;vec2 q=uv+vec2(cos(a),sin(a))*.07/view;if(q!=clamp(q,0.,1.))continue;
vec3 dc=texture(C,q).rgb-col;calm=max(calm,(1.-smoothstep(.022,.085,mix(texture(W,q).z,texture(T,q).z,.35)))*exp(-dot(dc,dc)*90.));}
sky=calm*(1.-.85*warm)*(1.-.7*grn)*smoothstep(.35,.7,uv.y);if(sky>.4)mode=1;}
float edge=smoothstep(.02,.1,length(v));
float wa=mix(.5,1.,night);
float wy=(.34*sin(w.x*3.1+sin(w.y*2.3)*1.2)+.2*sin(w.x*6.3-w.y*3.))*wa;
vec2 f=normalize(vec2(1.,wy));float ph=w.y*34.-3.4*sin(w.x*3.1+1.)-2.*sin(w.y*5.+w.x*2.),band=sin(ph);
for(int i=0;i<4;i++){if(V[i].w==0.)continue;vec2 d=p-V[i].xy;float r=length(d)+1e-4,R=V[i].z,kk=exp(-pow(r/R,3.))*abs(V[i].w);
vec2 tn=vec2(-d.y,d.x)/r*sign(V[i].w);tn=normalize(tn-d/r*.22);f=mix(f,tn,clamp(kk*1.7,0.,1.));
band=mix(band,sin(r/R*17.+sign(V[i].w)*ang(d)*2.),clamp(kk*1.5,0.,1.));}
float glow=0.,ring=0.,moon=0.;
for(int i=0;i<16;i++){if(i>=nS)break;vec2 d=p-St[i].xy;float r=length(d)+1e-4,R=abs(St[i].z),kk=St[i].w,q=r/R;if(q>1.5)continue;
float h=pow(clamp(1.-q,0.,1.),.85)*kk;f=mix(f,vec2(-d.y,d.x)/r,clamp((1.-smoothstep(.75,1.35,q))*kk*1.6,0.,1.));
h*=i<cl_?1.:smoothstep(.2,.7,sky);
if(St[i].z<0.)h*=.6;if(h>glow){glow=h;ring=.5+.5*cos(q*25.+ang(d));}
if(St[i].z<0.){float c=step(q,.42)*step(.36,length(d+vec2(.17,-.06)*R)/R);moon=max(moon,c*kk*step(.5,sky));}}
f=unit(f);
if(night>.05&&has>.5){float lw=x.r*1.2;for(int i=0;i<10;i++){float a=float(i)*2.4,r=.012+.0055*float(i);lw+=texture(X,uv+vec2(cos(a),sin(a))*r/view).r*(1.-r*9.);}
lw=min(lw*.16,.62)*night;if(lw>glow){glow=lw;ring=.5;}}
vec2 lv=vec2(up.y,-up.x),dir=f;float hold=1.-edge;
if(mode==1){hold=max(1.-edge,max(sky*swirl,glow*.9));dir=unit(mix(al(e,f),f,clamp(hold*(.35+.65*swirl),0.,1.)));}
else if(mode==2){vec2 gr=vec2(0);for(int i=0;i<8;i++){float a=float(i)*.785;vec2 q=vec2(cos(a),sin(a));
gr+=q*(texture(S0,uv+q*.045/view).g*.7+dot(textureLod(C,uv+q*.04/view,3.).rgb,LU)*1.6);}
float gl=length(gr);vec2 tn=vec2(-gr.y,gr.x)/(gl+1e-4);vec2 b=unit(mix(f,al(tn,f),smoothstep(.05,.3,gl)));
dir=unit(mix(b,al(e,b),.45*edge));dir=unit(mix(dir,f,clamp(glow*2.,0.,1.)));}
else if(mode==3){vec2 b=normalize(up+lv*.45*sin(w.y*9.+w.x*5.+time*.6*move));dir=unit(mix(b,al(e,b),.4*smoothstep(.04,.2,g)));}
else if(mode==4)dir=normalize(up+lv*(.25+.2*sin(w.x*14.+time*.9*move)));
else if(mode==5){vec2 b=normalize(lv+up*.35*(uv.x-.5)*(1.-x.g));float wv=k==11?.12*sin(w.y*40.+w.x*9.+time*move):0.;b=unit(b+up*wv);dir=unit(mix(b,al(e,b),.6*smoothstep(.05,.16,g)));}
else if(mode==6){vec2 b=abs(dot(e,up))>.7071?up:lv;e=al(e,b);dir=dot(e,b)>.906?b:e;dir=unit(mix(abs(dot(e,up))>.7071?up:lv,dir,edge));if(edge<.2)dir=fract(sin(dot(floor(w*9.),vec2(12.99,78.2)))*437.5)>.5?up:lv;}
else{vec2 b=unit(lv+up*.5*sin(w.x*7.+w.y*5.));dir=unit(mix(b,al(e,b),edge));}
float ce=0.;vec4 a0=texture(S0,uv),a1=texture(S1,uv),a2=texture(S2,uv);
for(int i=0;i<4;i++){vec2 q=uv+(i<2?vec2(i==0?1:-1,0):vec2(0,i==2?1:-1))*.009/view;ce+=dot(abs(texture(S0,q)-a0)+abs(texture(S1,q)-a1)+abs(texture(S2,q)-a2),vec4(1));}
o=vec4(dir*.5+.5,sky,max(smoothstep(.02,.16,g),smoothstep(.25,1.4,ce)*has));
m=vec4(glow,band*.5+.5,moon,ring);}`.replace('i<cl_?', 'float(i)<cl?'),

paint0: CATS + GRADE + `uniform sampler2D C,M,F;uniform float lodb,outline;in vec2 uv;layout(location=0)out vec4 o;layout(location=1)out vec4 h;
void main(){vec4 f=texture(F,uv),m=texture(M,uv),x;float mk;int k=catAt(uv,mk,x);bool d=k>5&&k<11||k==12;m.a=m.a*.99+(k==12&&f.z>.4?2.:0.);
vec3 c=grade(textureLod(C,uv,d?lodb+.6:lodb+2.).rgb,dot(textureLod(C,uv,lodb+5.).rgb,LU),k,x,m,f.w,vec2(.45,.5));
c=mix(c,ramp(k,0.)*(k==7?.5:1.),(1.-smoothstep(.5,.8,mk))*min(1.,cB[k].x*outline*2.));
o=vec4(c*mix(.88,.98,smoothstep(.5,.8,dot(c,LU))),1);h=vec4(.15,0,0,1);}`  /* bright walls: gaps between strokes must not read as grey patches */,

/* One extra fetch per fragment: the mask of the stroke's own category. */
stroke: `uniform sampler2D B,S0,S1,S2,X;uniform vec2 px;in vec2 q;flat in vec3 col,col2;flat in vec4 k;flat in ivec2 kt;layout(location=0)out vec4 o;layout(location=1)out vec4 h;
void main(){vec2 u=gl_FragCoord.xy*px;float m=kt.x==0?texture(S0,u)[kt.y]:kt.x==1?texture(S1,u)[kt.y]:kt.x==2?texture(S2,u)[kt.y]:texture(X,u).a;
float am=smoothstep(.25,.6,m)*k.y;if(am<.02)discard;
vec2 b=texture(B,vec2(q.x*.5+.5,(q.y*.5+.5)*.25+k.x)).rg;float a=smoothstep(.25,.6,b.r)*am;if(a<.02)discard;
o=vec4(mix(col,col2,smoothstep(.35,.75,b.g))*(.86+.27*b.g),a);h=vec4(b.g*k.z,0,0,a);}`,

entity: `uniform sampler2D B,S0,X;uniform vec2 px;in vec2 q;flat in vec4 c;flat in vec2 k;layout(location=0)out vec4 o;layout(location=1)out vec4 h;
void main(){vec2 u=gl_FragCoord.xy*px;if(k.x<=texture(X,u).g+.004)discard;vec2 s=texture(S0,u).rg;float m=k.y==1.?smoothstep(.4,.7,s.r+s.g):1.;
float a,g=.5;if(k.y==2.){float r=length(q);a=exp(-r*r*5.)*step(r,1.);}else{vec2 b=texture(B,vec2(q.x*.5+.5,(q.y*.5+.5)*.25)).rg;a=smoothstep(.2,.5,b.r);g=b.g;}
a*=c.a*m;if(a<.02)discard;o=vec4(c.rgb*(.9+.2*g),a);h=vec4(g,0,0,a);}`,

/* Catmull-Rom upsample, impasto lighting, canvas weave and bristle streaks generated at canvas resolution. */
final: `uniform sampler2D A,Hh,C,F,N;uniform vec2 ps,view,pan;uniform vec3 light;uniform float split,imp,short_;in vec2 uv;out vec4 o;
vec3 cr(vec2 u){vec2 s=u/ps,c=floor(s-.5)+.5,f=s-c;vec2 w0=f*(-.5+f*(1.-.5*f)),w1=1.+f*f*(-2.5+1.5*f),w2=f*(.5+f*(2.-1.5*f)),w3=f*f*(-.5+.5*f),w12=w1+w2;
vec2 a=(c-1.)*ps,b=(c+w2/w12)*ps,d=(c+2.)*ps;vec4 r=vec4(texture(A,b).rgb,1)*w12.x*w12.y;
r+=vec4(texture(A,vec2(b.x,a.y)).rgb,1)*w12.x*w0.y;r+=vec4(texture(A,vec2(a.x,b.y)).rgb,1)*w0.x*w12.y;
r+=vec4(texture(A,vec2(d.x,b.y)).rgb,1)*w3.x*w12.y;r+=vec4(texture(A,vec2(b.x,d.y)).rgb,1)*w12.x*w3.y;return clamp(r.rgb/r.a,0.,1.);}
float hh(vec2 d){return texture(Hh,uv+d*ps).r;}
void main(){if(uv.x<split){o=vec4(texture(C,uv).rgb,1);return;}
vec3 c=cr(uv);vec2 w=uv*view-pan,d=texture(F,uv).xy*2.-1.;d/=length(d)+1e-4;
float br=0.;vec2 np=w*short_/1.6/128.;for(int i=-3;i<=3;i++)br+=texture(N,np+d*float(i)*1.5/128.).r;br=(br/7.-.5);
float ht=hh(vec2(0));vec2 wv=w*250.;float weave=(sin(wv.x*6.283)*sin(wv.y*6.283))*.014;
vec2 gr=vec2(hh(vec2(-1,0))-hh(vec2(1,0)),hh(vec2(0,-1))-hh(vec2(0,1)))*1.5*imp+weave+vec2(-d.y,d.x)*br*.5*imp*(.4+ht);
vec3 n=normalize(vec3(gr,1.)),l=normalize(light),hv=normalize(l+vec3(0,0,1));
float df=dot(n,l)/l.z,s=pow(max(dot(n,hv),0.),46.)-pow(hv.z,46.);
c*=mix(1.,df,.62)*(1.+br*.16);c+=max(s,0.)*.3*vec3(1.,.97,.86);
c=mix(vec3(dot(c,LU)),c,1.1);o=vec4(clamp(c,0.,1.),1);}`,

debug: CATS + `uniform sampler2D C,F,M;uniform int mode;in vec2 uv;out vec4 o;
const vec3 CL[13]=vec3[13](vec3(60,160,235),vec3(250),vec3(30,120,40),vec3(90,220,70),vec3(170,110,60),vec3(120),vec3(200,70,60),vec3(0,255,255),vec3(255,140,0),vec3(255,0,255),vec3(255,0,0),vec3(0,200,200),vec3(40));
void main(){float m;vec4 x;int k=catAt(uv,m,x);vec3 c=CL[k]/255.;if(mode==2)c=vec3(x.g,x.b,x.r);if(mode==3)c=texture(F,uv).rgb;if(mode==4)c=texture(C,uv).rgb;if(mode==5)c=texture(M,uv).rgb;o=vec4(c,1);}`,
};

/* Curved 14-vertex stroke. Anchors live in world coordinates; each stroke belongs to the category at its anchor. */
const VSTROKE = H + LUM + `layout(location=0)in vec2 Q;layout(location=1)in vec4 R;
` + CATS + GRADE + `uniform sampler2D C,M,F;uniform vec2 view,pan,size;uniform float time,move,lodb,outline;uniform int layer;
out vec2 q;flat out vec3 col,col2;flat out vec4 k;flat out ivec2 kt;
vec2 fl(vec2 p){vec2 v=textureLod(F,p/view,0.).xy*2.-1.;float l=length(v);return l<1e-3?vec2(1,0):v/l;}
void main(){q=Q;vec2 D=view+2.*size.x,rr=R.xy,p,u;vec2 r=R.zw,r2=fract(r*vec2(57.31,91.77)+r.yx*13.7);
float t=fract(time*(.1+.08*r2.x)+r.x),env=1.,keep=0.,mk;vec4 x,f,m;int c=12;
for(int it=0;it<3;it++){ // fine layers: strokes that landed on a calm area look for a second and third place
p=mod(rr*D+pan,D)-size.x;u=p/view;c=catAt(u,mk,x);float sky0=textureLod(F,u,0.).z;
float mv=step(.001,move)*(c==0||c==1||c==11?cB[c].z:c==12?smoothstep(.15,.5,sky0):0.);env=1.;
if(mv>.01){for(int i=0;i<2;i++)p+=fl(p)*(t-.5)*size.x*1.1*move*mv;env=smoothstep(0.,.22,t)*smoothstep(1.,.78,t);u=p/view;float m2;vec4 x2;int c2=catAt(u,m2,x2);if(c2!=c)env*=smoothstep(.75,.45,m2);}
f=textureLod(F,u,0.);m=textureLod(M,u,0.);
bool det=c==9||c==10||c==7||c==8;float e=f.w*(1.-.7*f.z);
if(float(layer)>mod(cB[c].w,8.)+(c<2&&m.x>.02?1.:0.))keep=0.;
else if(layer==4)keep=det?1.:smoothstep(.2,.5,e);
else if(layer==3)keep=det?1.:smoothstep(.3,.65,e)*step(m.x,.25);
else if(layer==2)keep=det?1.:max(smoothstep(.12,.4,max(e,max(m.x*.9,m.z))),c==2||c==3?.9:c==6||c==4||c==5?.75:c==11?.8:0.);
else if(layer==1)keep=1.-.35*f.w*(1.-f.z);
else keep=det?0.:1.-.85*f.w;
if(keep>.08||layer<2)break;rr=fract(rr+vec2(.7548777,.5698403));}
m.a=m.a*.99+(c==12&&f.z>.4?2.:0.);
float inv=c<2?.45:x.g,ds=mix(.55,1.25,inv);
float W0=size.y*cA[c].z*ds,L=size.x*(.7+.6*r.y)*cA[c].y*ds*(layer>=2?1.:mix(1.,.6,f.w*(1.-f.z)))*.5*(m.x>.1?.62:1.);
vec3 s=textureLod(C,u,max(0.,lodb+log2(W0)+(layer>1?-.15:.85))).rgb;col=grade(s,dot(textureLod(C,u,lodb-4.8).rgb,LU),c,x,m,f.w,r2);
float W1=W0*(.75+.5*r2.y)*keep*env,ol=0.;
if(layer>1&&m.x<.2&&cB[c].x>0.){float a=dot(s,LU),b=dot(textureLod(C,u,max(0.,lodb+log2(W0)+3.)).rgb,LU);
ol=min(1.,outline*cB[c].x*max(r.y<.4&&layer==2?1.6*f.w*(1.-f.z)*smoothstep(-.01,.06,b-a):0.,r.y<.75?2.2*(1.-smoothstep(.62,.93,mk))*min(1.,.45+x.g*3.):0.));
col=mix(col,ramp(c==7?6:c,.0)*mix(1.2,.8,night),ol);W1*=mix(1.,.62,ol);}
col2=mix(col,c==12?col*1.1:mix(ramp(c,dot(col,LU)+.12),ramp(c==7?7:13+c,dot(col,LU)+.1),r2.x*.5),.22*(1.-ol)*pal*(1.-smoothstep(.02,.2,m.x)));
vec2 d=fl(p),z=p;
for(int i=0;i<3;i++){vec2 n=fl(z);if(dot(n,d)<0.)n=-n;d=normalize(mix(d,n,.8));z+=d*Q.x*L/3.;}
z+=vec2(-d.y,d.x)*Q.y*W1;
k=vec4(floor(r.x*4.)*.25,layer==0?.96:.93,(.55+.45*r2.x)*cB[c].y*mix(.5,1.2,inv),0);kt=ivec2(c/4,c%4);
gl_Position=keep*env<.08?vec4(2,2,2,1):vec4(z/view*2.-1.,0,1);}`;

const VENT = H + `layout(location=0)in vec2 Q;layout(location=2)in vec4 a;layout(location=3)in vec4 b;layout(location=4)in vec4 e;
uniform vec2 view;out vec2 q;flat out vec4 c;flat out vec2 k;
void main(){q=Q;c=b;k=e.zw;vec2 d=vec2(cos(a.z),sin(a.z)),n=vec2(-d.y,d.x);vec2 p=a.xy+d*Q.x*a.w+n*(e.y*a.w*Q.x*Q.x+Q.y*e.x*(e.w==1.?1.1-.5*abs(Q.x):1.));gl_Position=vec4(p/view*2.-1.,0,1);}`;

export const SOURCES = {};
for (const n in FS) SOURCES[n] = [n === 'stroke' ? VSTROKE : n === 'entity' ? VENT : VQ, H + LUM + FS[n]];
