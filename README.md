# Mama Dukan

Express app hosted on Vercel, with Supabase Auth, PostgreSQL and Storage.

## 1. Set up Supabase

1. Open the Supabase project and go to **SQL Editor**.
2. Open `supabase/setup.sql` from this repository, paste its complete contents into a new SQL query, and run it.
3. In **Project Settings -> API**, copy the Project URL, publishable key, and service_role secret key.
4. In **Authentication -> Users**, create the shop administrator user with the email and password you want to use.
5. In SQL Editor, promote that user by replacing the email below and running:
   `update public.profiles set role = 'admin' where email = 'YOUR_ADMIN_EMAIL';`
   If no profile row exists yet, create it after the first signup using:
   `insert into public.profiles (id,name,email,role) select id, coalesce(raw_user_meta_data->>'name','Admin'), email, 'admin' from auth.users where email = 'YOUR_ADMIN_EMAIL' on conflict (id) do update set role='admin';`

## 2. Vercel environment variables

Add these under Project -> Settings -> Environment Variables for **Production, Preview and Development**:

- `SUPABASE_URL`: your Supabase Project URL
- `SUPABASE_ANON_KEY`: your Supabase publishable/anon key
- `SUPABASE_SERVICE_ROLE_KEY`: your Supabase service_role secret key (server-side only; never put it in GitHub or browser code)

Then redeploy.

## 3. Local development

```sh
npm install
SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... npm start
```

Customer sign-up, sign-in, products, orders, admin tools and image uploads use Supabase. Images are stored in the public `product-images` bucket. Payments remain cash on delivery.
