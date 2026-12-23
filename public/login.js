otpLogin($('#otp'), { purpose: 'host', onDone: () => { location = new URLSearchParams(location.search).get('next') === 'checkout' ? '/checkout' : '/dashboard'; } });
