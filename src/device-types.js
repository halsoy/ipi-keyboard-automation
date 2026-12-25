'use strict';

// Device types verified against IPI's published device list.
// Only classify VID/PID pairs whose entries all have the same type. This is
// discovery scoping, never permission to access hardware that isn't paired.
// Unknown future models can still be assigned through the native device picker.
const knownTypes = new Map([
  ...[4188, 4204, 4320].map(pid => [`14126:${pid}`, 'keyboard']),
  ...[4116, 4117, 4136, 4182, 4293, 4294, 4329, 4330, 4344, 4345].map(pid => [`14126:${pid}`, 'mouse']),
  ...[62741, 62743, 64334, 64335].map(pid => [`13652:${pid}`, 'mouse'])
]);

function deviceType(device) { return knownTypes.get(`${device.vendorId}:${device.productId}`) || null; }
module.exports = { deviceType };
