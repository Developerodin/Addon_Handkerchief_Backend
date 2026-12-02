import express from 'express';
import passport from 'passport';
import { jwtStrategy } from '../../src/config/passport.js';
import styleCodeRoute from '../../src/routes/v1/styleCode.route.js';
import whmRoute from '../../src/routes/v1/whm/index.js';
import { errorConverter, errorHandler } from '../../src/middlewares/error.js';

const app = express();
app.use(express.json());
app.use(passport.initialize());
passport.use('jwt', jwtStrategy);
app.use('/v1/style-codes', styleCodeRoute);
app.use('/v1/whm', whmRoute);
app.use(errorConverter);
app.use(errorHandler);

export default app;
