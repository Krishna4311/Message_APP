import { dispatch } from './dispatch.ts';

Deno.serve((request) => dispatch(request, {
  supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
  serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  dispatchSecret: Deno.env.get('PUSH_DISPATCH_SECRET') ?? '',
  vapid: {
    subject: Deno.env.get('VAPID_SUBJECT') ?? '',
    publicKey: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
    privateKey: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
  },
}));
