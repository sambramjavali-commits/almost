import { app } from './app.js';
import { env } from './config.js';

app.listen(env.PORT, () => console.log(`ECPMS API listening on :${env.PORT}`));
