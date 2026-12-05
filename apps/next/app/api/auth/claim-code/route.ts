import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '../../../../lib/supabase-server';
import { getHubBaseUrl, isTrustedRedirectHost } from '../../../../lib/env';
import { validateProfileUsername } from '../../../../lib/username';

function getSafeRedirectUrl(req: NextRequest, customRedirectUrl?: unknown): string {
  if (typeof customRedirectUrl === 'string') {
    const cleanUrl = customRedirectUrl.trim();
    if (cleanUrl.startsWith('/')) {
      const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
      const proto = req.headers.get('x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https');
      const baseUrl = host && !host.includes('localhost') ? `${proto}://${host}` : getHubBaseUrl(host);
      return `${baseUrl}${cleanUrl}`;
    }

    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (isTrustedRedirectHost(parsed.hostname)) {
          return parsed.toString();
        }
      }
    } catch {
      // Ignore URL parse error and fall back to default
    }
  }

  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
  const proto = req.headers.get('x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https');

  // Default fallback if host is real domain
  if (host && !host.includes('localhost')) {
    return `${proto}://${host}/dashboard`;
  }

  // Fallback using environment detection (hub-stag.sunshade.icu for staging, hub.sunshade.icu for prod)
  const baseUrl = getHubBaseUrl(host);
  return `${baseUrl}/dashboard`;
}

async function upsertClaimProfile(
  serviceClient: ReturnType<typeof createServiceClient>,
  params: { userId: string; email: string; fullName: string; username: string }
): Promise<{ status: number; error: string } | null> {
  const displayName = params.fullName || params.username || params.email.split('@')[0];
  const { error } = await serviceClient.from('profiles').upsert({
    id: params.userId,
    email: params.email,
    display_name: displayName,
    ...(params.username ? { username: params.username } : {}),
    status: 'active',
    updated_at: new Date().toISOString(),
  });

  if (!error) return null;

  if (error.code === '23505' && params.username) {
    return { status: 409, error: 'That username is already taken. Please choose another one.' };
  }
  return { status: 400, error: error.message || 'Failed to save citizen profile.' };
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const rawCode = body?.code;
    const rawEmail = body?.email;
    const fullName = typeof body?.fullName === 'string' ? body.fullName.trim() : '';
    const rawUsername = typeof body?.username === 'string' ? body.username.trim() : '';
    let username = '';
    if (rawUsername) {
      const usernameValidation = validateProfileUsername(rawUsername);
      if (!usernameValidation.valid) {
        return NextResponse.json({ error: usernameValidation.error }, { status: 400 });
      }
      username = usernameValidation.normalized;
    }
    const password = typeof body?.password === 'string' ? body.password : '';
    const rawRedirect =
      typeof body?.redirect_to === 'string'
        ? body.redirect_to
        : typeof body?.redirectTo === 'string'
        ? body.redirectTo
        : typeof body?.redirect === 'string'
        ? body.redirect
        : req.nextUrl.searchParams.get('redirect_to') || req.nextUrl.searchParams.get('redirect');

    if (!rawCode || typeof rawCode !== 'string') {
      return NextResponse.json({ error: 'An 8-character auth code is required.' }, { status: 400 });
    }

    const cleanCode = rawCode.trim().toUpperCase();

    // 1. Full 8-character alphanumeric check (A-Z, 0-9)
    if (!/^[A-Z0-9]{8}$/.test(cleanCode)) {
      return NextResponse.json({ error: 'Invalid code format. Must be an 8-character alphanumeric code.' }, { status: 400 });
    }

    const serviceClient = createServiceClient();

    // 2. Verify code via PostgreSQL stored procedure claim_user_auth_code
    const { data: claimData, error: claimError } = await serviceClient.rpc('claim_user_auth_code', {
      p_code: cleanCode,
    });

    if (claimError || !claimData || (!claimData.user_id && !claimData.email && !claimData.success)) {
      return NextResponse.json({ error: claimError?.message || 'Invalid or expired auth code.' }, { status: 400 });
    }

    // 3. Determine user email
    let targetEmail = (rawEmail && typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '') || claimData.email;

    if (!targetEmail && claimData.user_id) {
      const { data: userData } = await serviceClient.auth.admin.getUserById(claimData.user_id);
      targetEmail = userData?.user?.email;
    }

    if (!targetEmail) {
      return NextResponse.json({ error: 'User email associated with this code was not found.' }, { status: 404 });
    }

    // 4. Provision or update user in Supabase Auth & public.profiles table
    let authUserId = claimData.user_id as string | undefined;
    let profileSaved = false;

    if (username) {
      let conflictQuery = serviceClient
        .from('profiles')
        .select('id')
        .ilike('username', username.replace(/_/g, '\\_'));
      if (authUserId) {
        conflictQuery = conflictQuery.neq('id', authUserId);
      }
      const { data: conflictingProfile } = await conflictQuery.maybeSingle();
      if (conflictingProfile?.id) {
        return NextResponse.json(
          { error: 'That username is already taken. Please choose another one.' },
          { status: 409 }
        );
      }
    }

    if (password) {
      if (password.length < 8) {
        return NextResponse.json({ error: 'Password must be at least 8 characters long.' }, { status: 400 });
      }

      // Check if Auth user exists by ID first, then by profile lookup
      let existingAuthUser = null;
      if (authUserId) {
        try {
          const { data: userById } = await serviceClient.auth.admin.getUserById(authUserId);
          if (userById?.user) {
            existingAuthUser = userById.user;
          }
        } catch {
          // User might not exist in Auth yet
        }
      }

      if (!existingAuthUser) {
        const { data: existingProfile } = await serviceClient
          .from('profiles')
          .select('id, email')
          .eq('email', targetEmail)
          .maybeSingle();

        if (existingProfile?.id) {
          try {
            const { data: userById } = await serviceClient.auth.admin.getUserById(existingProfile.id);
            if (userById?.user) {
              existingAuthUser = userById.user;
              authUserId = existingProfile.id;
            }
          } catch {
            // Profile exists without matching Auth user
          }
        }
      }

      if (existingAuthUser && authUserId) {
        // Reserve/validate the profile handle BEFORE mutating existing Auth credentials.
        const { data: priorProfile } = await serviceClient
          .from('profiles')
          .select('display_name, username, status')
          .eq('id', authUserId)
          .maybeSingle();

        const upsertFailure = await upsertClaimProfile(serviceClient, {
          userId: authUserId,
          email: targetEmail,
          fullName,
          username,
        });
        if (upsertFailure) {
          return NextResponse.json({ error: upsertFailure.error }, { status: upsertFailure.status });
        }
        profileSaved = true;

        const { error: updateAuthErr } = await serviceClient.auth.admin.updateUserById(authUserId, {
          password,
          email_confirm: true,
          app_metadata: {
            ...((existingAuthUser.app_metadata as Record<string, any>) || {}),
            invite_redeemed: true,
            invite_redeemed_at: new Date().toISOString(),
          },
          user_metadata: {
            full_name: fullName || existingAuthUser.user_metadata?.full_name || '',
            username: username || existingAuthUser.user_metadata?.username || '',
          },
        });
        if (updateAuthErr) {
          if (priorProfile) {
            await serviceClient
              .from('profiles')
              .update({
                display_name: priorProfile.display_name,
                username: priorProfile.username,
                status: priorProfile.status,
              })
              .eq('id', authUserId);
          }
          console.error('[claim-code] Failed to update Auth user password:', updateAuthErr);
          return NextResponse.json(
            { error: `Failed to update password: ${updateAuthErr.message}` },
            { status: 400 }
          );
        }
      } else {
        const { data: newAuthData, error: createAuthErr } = await serviceClient.auth.admin.createUser({
          email: targetEmail,
          password,
          email_confirm: true,
          app_metadata: {
            invite_redeemed: true,
            invite_redeemed_at: new Date().toISOString(),
          },
          user_metadata: {
            full_name: fullName,
            username,
          },
        });

        if (createAuthErr || !newAuthData.user) {
          // If user already exists in auth.users, fetch by email from database and reserve profile before password update
          if (createAuthErr?.message?.toLowerCase().includes('already') || (createAuthErr as any)?.status === 422) {
            const { data: profileRow } = await serviceClient
              .from('profiles')
              .select('id, display_name, username, status')
              .eq('email', targetEmail)
              .maybeSingle();

            if (profileRow?.id) {
              authUserId = profileRow.id;
              const upsertFailure = await upsertClaimProfile(serviceClient, {
                userId: profileRow.id,
                email: targetEmail,
                fullName,
                username,
              });
              if (upsertFailure) {
                return NextResponse.json({ error: upsertFailure.error }, { status: upsertFailure.status });
              }
              profileSaved = true;

              const { error: fallbackUpdateErr } = await serviceClient.auth.admin.updateUserById(profileRow.id, {
                password,
                email_confirm: true,
                app_metadata: {
                  invite_redeemed: true,
                  invite_redeemed_at: new Date().toISOString(),
                },
              });
              if (fallbackUpdateErr) {
                await serviceClient
                  .from('profiles')
                  .update({
                    display_name: profileRow.display_name,
                    username: profileRow.username,
                    status: profileRow.status,
                  })
                  .eq('id', profileRow.id);
                return NextResponse.json(
                  { error: `Account setup failed: ${fallbackUpdateErr.message}` },
                  { status: 400 }
                );
              }
            } else {
              return NextResponse.json(
                { error: `An account with ${targetEmail} is already registered. Please sign in or use password reset.` },
                { status: 400 }
              );
            }
          } else {
            return NextResponse.json(
              { error: `Account creation failed: ${createAuthErr?.message || 'Failed to create user credential.'}` },
              { status: 400 }
            );
          }
        } else {
          authUserId = newAuthData.user.id;
          const upsertFailure = await upsertClaimProfile(serviceClient, {
            userId: newAuthData.user.id,
            email: targetEmail,
            fullName,
            username,
          });
          if (upsertFailure) {
            await serviceClient.auth.admin.deleteUser(newAuthData.user.id);
            return NextResponse.json({ error: upsertFailure.error }, { status: upsertFailure.status });
          }
          profileSaved = true;
        }
      }
    }

    // Upsert profile in public.profiles table when password update/create was skipped
    if (authUserId && !profileSaved) {
      const upsertFailure = await upsertClaimProfile(serviceClient, {
        userId: authUserId,
        email: targetEmail,
        fullName,
        username,
      });
      if (upsertFailure) {
        return NextResponse.json({ error: upsertFailure.error }, { status: upsertFailure.status });
      }
    }

    // 5. Generate magic login link with validated redirect origin
    const redirectUrl = getSafeRedirectUrl(req, rawRedirect);
    const { data: linkData, error: linkError } = await serviceClient.auth.admin.generateLink({
      type: 'magiclink',
      email: targetEmail,
      options: {
        redirectTo: redirectUrl,
      },
    });

    if (linkError || !linkData?.properties?.action_link) {
      return NextResponse.json({ error: 'Failed to generate authentication link.' }, { status: 500 });
    }

    // Ensure action_link redirect_to param matches redirectUrl
    let finalActionLink = linkData.properties.action_link;
    try {
      const linkUrlObj = new URL(finalActionLink);
      linkUrlObj.searchParams.set('redirect_to', redirectUrl);
      finalActionLink = linkUrlObj.toString();
    } catch (e) {
      console.warn('[claim-code] Failed to rewrite action_link redirect_to URL:', e);
    }

    // 6. Invalidate code AFTER successful setup
    await serviceClient
      .from('user_auth_codes')
      .update({ used_at: new Date().toISOString(), is_active: false })
      .eq('code', cleanCode);

    return NextResponse.json({
      success: true,
      email: targetEmail,
      redirect_url: redirectUrl,
      action_link: finalActionLink,
      message: 'Auth code successfully claimed! Your SunShade account is active.',
    });
  } catch (err: any) {
    console.error('[claim-code] Error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}
