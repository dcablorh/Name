/** Display-only public profile metadata. Never an ownership proof or identity
 * commitment input; no provider token, raw profile, biography, email or phone. */
function displayName(value){
  if(typeof value!=='string')return undefined;
  const clean=value.trim().normalize('NFC');
  // Avoid invisible control/bidi spoofing, markup and excessive display names.
  if(!clean||[...clean].length>96||/[<>\p{Cc}\p{Cf}]/u.test(clean))return undefined;
  return clean;
}
function strictHttps(value,host){
  if(typeof value!=='string'||value.length>512||/[\s\x00-\x1f\x7f]/.test(value))return null;
  try{
    const u=new URL(value);
    if(u.protocol!=='https:'||u.hostname!==host||u.username||u.password||u.port||u.hash)return null;
    return u;
  }catch{return null;}
}
export function githubPublicProfile(identity,user){
  const profile={platform:identity.platform,handle:identity.handle},name=displayName(user?.name);
  if(name)profile.displayName=name;
  const avatar=strictHttps(user?.avatar_url,'avatars.githubusercontent.com');
  if(avatar&&avatar.pathname==='/u/'+identity.stableId&&[...avatar.searchParams].every(([k,v])=>['v','s'].includes(k)&&/^\d{1,4}$/.test(v))){
    // Fixed official public avatar path, not a caller-provided CDN or tracker.
    profile.avatarUrl='https://avatars.githubusercontent.com/u/'+identity.stableId+'?v=4&s=96';
  }
  return profile;
}
export function xPublicProfile(identity,user){
  const profile={platform:identity.platform,handle:identity.handle},name=displayName(user?.name);
  if(name)profile.displayName=name;
  const avatar=strictHttps(user?.profile_image_url,'pbs.twimg.com');
  if(avatar&&/^\/profile_images\/[0-9]{1,30}\/[A-Za-z0-9_.%-]{1,128}$/.test(avatar.pathname)&&!avatar.search&&
    !avatar.pathname.includes('%')&&!avatar.pathname.includes('..'))profile.avatarUrl=avatar.href;
  return profile;
}
export function recipientProfile(identity){
  // Only profile builders called with official provider public data can supply extras.
  // Directory / authenticated OAuth / absent metadata use the canonical public handle.
  const base={platform:identity.platform,handle:identity.handle};
  if(identity.publicProfile?.platform!==identity.platform||identity.publicProfile?.handle!==identity.handle)return base;
  return {...base,...(identity.publicProfile.displayName?{displayName:identity.publicProfile.displayName}:{}),
    ...(identity.publicProfile.avatarUrl?{avatarUrl:identity.publicProfile.avatarUrl}:{})};
}
