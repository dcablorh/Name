import test from 'node:test';
import assert from 'node:assert/strict';
import {parseGreetingClaim,personalizeClaimLink,claimGreeting} from '../claim-greeting.js';
const sender='G'+'A'.repeat(55),id='a'.repeat(64),route='#real-usdc',base=route+'/claim/'+sender+'/'+id;
test('original and personalized links preserve the exact same sender and payment ID',()=>{
 const plain=parseGreetingClaim(base,route),named=parseGreetingClaim(base+'?to=example-friend',route);
 assert.deepEqual(plain,{sender,paymentId:id,hint:null});
 assert.deepEqual(named,{sender,paymentId:id,hint:'example-friend'});
 assert.equal(parseGreetingClaim(base,'#real'),null);
 assert.equal(personalizeClaimLink('https://example.com/'+base,'example-friend'),'https://example.com/'+base+'?to=example-friend');
});
test('untrusted labels cannot supply payment identifiers, HTML, or multiple fields',()=>{
 for(const q of ['to=%3Cscript%3E','to=a&to=b','to=alice&sender=evil','to='+('a'.repeat(40))]){
  assert.deepEqual(parseGreetingClaim(base+'?'+q,route),{sender,paymentId:id,hint:null});
 }
 assert.equal(parseGreetingClaim(route+'/claim/invalid/'+id+'?to=alice',route),null);
});
test('greet only for an independently loaded claimable payment; verified identity wins',()=>{
 const pending={status:'Pending',claimable:true,amount:'4.0000000'};
 assert.deepEqual(claimGreeting(pending,null,'example-friend'),{heading:'Hey, @example-friend!',amount:'4',source:'link'});
 assert.deepEqual(claimGreeting(pending,null,null),{heading:'Hey there!',amount:'4',source:'none'});
 assert.deepEqual(claimGreeting(pending,{identityVerified:true,handle:'canonical'},'alias'),{heading:'Hey, @canonical!',amount:'4',source:'verified'});
 assert.equal(claimGreeting({...pending,status:'Claimed'},null,'alias'),null);
 assert.equal(claimGreeting(null,null,'alias'),null);
 assert.equal(claimGreeting({...pending,amount:'0.1000000'},null,null).amount,'0.1');
});

import {preferredProofMethod} from '../real-payments.js';
test('OAuth is preferred when configured, and Gist remains available when it is the only method',()=>{
 assert.equal(preferredProofMethod(['gist','oauth']),'oauth');
 assert.equal(preferredProofMethod(['oauth','gist']),'oauth');
 assert.equal(preferredProofMethod(['gist']),'gist');
 assert.equal(preferredProofMethod(['oauth']),'oauth');
});
