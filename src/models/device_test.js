/**
 * Copyright 2019 Arcus Project
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import 'mocha/mocha';
import assert from 'chai';
import sinon from 'sinon';
import fixture from 'can-fixture/';
import llx from 'lolex';
import canMap from 'can-map';
import config from 'i2web/config';
import Errors from 'i2web/plugins/errors';
import addAppState from 'i2web/test/util/addAppState';
import Cornea from 'i2web/cornea/';
import switchDevices from 'i2web/models/fixtures/data/device/switches.json';
import thermostats from 'i2web/models/fixtures/data/device/thermostats.json';
import temperatureConverter from 'i2web/plugins/temperature-converter';
import Device, { SETPOINT_HOLD_MS } from 'i2web/models/device';

const url = `POST ${config.apiUrl.replace(/\/$/, '')}/prodcat/GetProduct`;

// A product the startup GetProducts list leaves out (canbrowse=false), so the
// device has to fetch it on its own
const product = {
  'product:id': 'aa159b',
  'product:vendor': 'Springs Window Fashions',
  'product:name': 'Multichannel Remote',
  'product:shortName': 'Remote',
};

// Retries check until it stops throwing, then calls done
function eventually(check, done, tries = 50) {
  try {
    check();
    done();
  } catch (e) {
    if (tries <= 0) {
      done(e);
    } else {
      setTimeout(() => eventually(check, done, tries - 1), 20);
    }
  }
}

describe('i2web/models/device', function device() {
  let sandbox;
  let products;
  let cleanupAppState;

  before(function before() {
    fixture.on = true;
  });

  beforeEach(function beforeEach() {
    sandbox = sinon.sandbox.create();
    sandbox.stub(Errors, 'log');
    products = new canMap({});
    cleanupAppState = addAppState({
      products,
      place: { 'base:address': 'SERV:place:test' },
    });
    fixture(url, (request, response) => {
      response(200, { payload: { attributes: { product } } });
    });
  });

  afterEach(function afterEach() {
    fixture(url, null);
    cleanupAppState();
    sandbox.restore();
  });

  // Each test gets its own address: the model reuses an existing instance with the
  // same address, which would keep the fixture's productId or an earlier test's product
  let deviceCount = 0;
  function newDevice() {
    deviceCount += 1;
    const id = `product-test-${deviceCount}`;
    return new Device(Object.assign({}, switchDevices[0], {
      'base:id': id,
      'base:address': `DRIV:dev:${id}`,
      'dev:productId': product['product:id'],
    }));
  }

  describe('product', function productTests() {
    it('shows the brand of a product it had to fetch', function bound(done) {
      const dev = newDevice();
      const names = [];
      // Bind the way a template does
      dev.bind('productName', (ev, name) => names.push(name));
      assert.isNull(dev.attr('productName'));

      eventually(() => {
        assert.deepEqual(names, ['Springs Window Fashions Remote']);
        assert.equal(dev.attr('product.product:vendor'), 'Springs Window Fashions');
        assert.isTrue(products.hasOwnProperty('aa159b'), 'the product is cached for other devices');
        assert.equal(Errors.log.args.map(args => String(args[0])).join('; '), '', 'nothing is logged');
      }, done);
    });

    it('caches a product read once without a binding and logs no error', function unbound(done) {
      const dev = newDevice();
      assert.isUndefined(dev.attr('product'));

      eventually(() => {
        assert.isTrue(products.hasOwnProperty('aa159b'));
        assert.equal(Errors.log.args.map(args => String(args[0])).join('; '), '', 'nothing is logged');
        assert.equal(dev.attr('productName'), 'Springs Window Fashions Remote');
      }, done);
    });
  });

  describe('thermostat setpoints', function setpointTests() {
    const heat = 'therm:heatsetpoint';
    let clock;
    let dev;

    beforeEach(function beforeEach() {
      clock = llx.install();
      deviceCount += 1;
      const id = `setpoint-test-${deviceCount}`;
      dev = new Device(Object.assign({}, thermostats[0], {
        'base:id': id,
        'base:address': `DRIV:dev:${id}`,
        [heat]: temperatureConverter(65, 'C'),
      }));
    });

    afterEach(function afterEach() {
      clock.uninstall();
    });

    // Pushes the thermostat reporting its heat setpoint, which the platform keeps to a
    // tenth of a degree C
    function report(fahrenheit) {
      Cornea.emit('dev base:ValueChange', {
        'base:address': dev.attr('base:address'),
        [heat]: Math.round(temperatureConverter(fahrenheit, 'C') * 10) / 10,
      });
    }

    // The user steps the setpoint, as the controls do
    function setHeat(fahrenheit) {
      dev.attr(heat, temperatureConverter(fahrenheit, 'C'));
    }

    function shownHeat() {
      return temperatureConverter(dev.attr(heat));
    }

    it('applies a reported setpoint the user is not changing', function notChanging() {
      report(70);
      assert.equal(shownHeat(), 70);
    });

    it('keeps the setpoint the user is changing when an earlier step is reported', function earlierStep() {
      setHeat(68);
      clock.tick(SETPOINT_HOLD_MS - 1000);
      setHeat(72);
      clock.tick(5000);
      report(68);
      assert.equal(shownHeat(), 72, 'each change restarts the hold');
    });

    it("takes the report of the user's setpoint and ends the hold", function caughtUp() {
      setHeat(72);
      report(72);
      assert.closeTo(dev.attr(heat), 22.2, 0.0001, 'the reported value replaces the one sent');

      // someone changes it at the thermostat
      report(70);
      assert.equal(shownHeat(), 70);
    });

    it("shows the last report when the user's setpoint is never reported", function neverReported() {
      setHeat(85);
      // the thermostat holds it to its maximum
      report(80);
      assert.equal(shownHeat(), 85);

      clock.tick(SETPOINT_HOLD_MS);
      assert.equal(shownHeat(), 80);

      setHeat(75);
      clock.tick(SETPOINT_HOLD_MS);
      assert.equal(shownHeat(), 75, 'the hold forgets what it showed');
    });
  });
});
