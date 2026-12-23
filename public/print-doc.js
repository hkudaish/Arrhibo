// Opens the browser print dialog for the printable invoice and contract pages (inline scripts are not allowed by the CSP).
if (location.search.indexOf('print=1') >= 0) window.print();
