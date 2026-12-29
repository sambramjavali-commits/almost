-- Fictional demo geography only. These are illustrative points, not verified or operational posts.
insert into public.police_stations (name, code, taluk) values
  ('DEMO Station North', 'DEMO-PS-N', 'Demo taluk'),
  ('DEMO Station South', 'DEMO-PS-S', 'Demo taluk')
on conflict (code) do nothing;

insert into public.checkposts (police_station_id, name, code, latitude, longitude, taluk, location_source)
select ps.id, demo.name, demo.code, demo.latitude, demo.longitude, 'DEMO taluk', 'fictional-demo-coordinate'
from (values
  ('DEMO Station North', 'DEMO-CP-01', 'DEMO Checkpost 01 (fictional)', 13.9299::double precision, 75.5681::double precision),
  ('DEMO Station South', 'DEMO-CP-02', 'DEMO Checkpost 02 (fictional)', 13.9000::double precision, 75.6400::double precision)
) as demo(station_name, code, name, latitude, longitude)
join public.police_stations ps on ps.name = demo.station_name
on conflict (code) do nothing;
