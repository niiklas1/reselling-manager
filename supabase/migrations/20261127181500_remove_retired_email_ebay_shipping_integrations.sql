-- Remove retired integrations while preserving products, sale data, and invoice receipts.
-- Preflight verified that no eBay or shipping-tracking rows exist and that no product
-- has legacy tracking values. The obsolete Gmail settings are no longer referenced.

drop table if exists public.shipping_trackings;
drop table if exists public.ebay_orders;
drop table if exists public.ebay_listings;
drop table if exists public.ebay_oauth_states;
drop table if exists public.ebay_connections;

alter table public.products
  drop column if exists incoming_carrier,
  drop column if exists incoming_tracking_number,
  drop column if exists incoming_tracking_url,
  drop column if exists outgoing_carrier,
  drop column if exists outgoing_tracking_number,
  drop column if exists outgoing_tracking_url;

alter table public.user_settings
  drop column if exists gmail_client_id,
  drop column if exists gmail_learning_hints;
