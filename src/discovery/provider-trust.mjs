// SR-03: local independent policy, never learn trust from signed route hints.
import {check,validId} from "./contacts.mjs";
import {verifyRoute,PersistentRouteGuard} from "./routes.mjs";
import {acquireCapability} from "./capability-client.mjs";

function approvedIssuer(approve, context){
 const issuer=approve(Object.freeze({...context}));
 if(issuer===null||issuer===undefined||issuer===false)return null;
 return validId(issuer);
}

export async function resolveApprovedProvider(routeWire,{networkId,requester,target,role="offer",approve=()=>null,clock=Date.now}={}){
 for(const id of [networkId,requester,target])validId(id);
 check(requester!==target&&["offer","answer"].includes(role),"Invalid provider parties or role");
 check(typeof approve==="function"&&typeof clock==="function","Provider policy required");
 const route=await verifyRoute(routeWire,networkId,clock());
 const owner=role==="offer"?target:requester;
 check(route.body.peerId===owner,"Wrong route owner");
 check(route.body.expires>clock(),"Expired route");
 for(const endpoint of route.body.endpoints){
  const url=new URL(endpoint);
  if(url.protocol!=="https:")continue;
  const context={networkId,requester,target,role,owner,endpoint,routeHash:route.hash};
  const issuer=approvedIssuer(approve,context);
  if(issuer!==null){
   check(route.body.expires>clock(),"Expired route");
   return Object.freeze({...context,issuer,providerURL:new URL("/capability",url.origin).href,expires:route.body.expires});
  }
 }
 throw Error("No independently approved HTTPS provider");
}

export async function acquireFromApprovedRoute(identity,routeWire,{networkId,target,role="offer",approve=()=>null,replay,ledger}={}){
 if(ledger!==undefined){check(ledger instanceof PersistentRouteGuard,"Invalid persistent route guard");ledger.assertScope(networkId,identity.peerId);await ledger.assertCurrent(routeWire)}
 const selected=await resolveApprovedProvider(routeWire,{networkId,requester:identity.peerId,target,role,approve});
 const {owner,routeHash,issuer,endpoint,providerURL,expires}=selected;
 const context={networkId,requester:identity.peerId,target,role,owner,endpoint,routeHash};
 const allow=b=>Date.now()<expires&&b.networkId===networkId&&b.requester===identity.peerId&&b.target===target&&b.role===role&&b.routeHash===routeHash&&b.endpoint===endpoint&&b.issuer===issuer&&b.providerURL===providerURL&&approvedIssuer(approve,context)===issuer;
 if(ledger!==undefined)await ledger.assertCurrent(routeWire);
 const result=await acquireCapability(identity,routeWire,{networkId,target,role,endpoint,issuer,providerURL,allow,replay});
 if(ledger!==undefined){await ledger.assertCurrent(routeWire);check(Date.now()<expires&&approvedIssuer(approve,context)===issuer,"Capability authorization denied")}
 return result;
}
