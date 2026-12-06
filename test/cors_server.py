import http.server, functools, sys
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*'); self.send_header('Cross-Origin-Resource-Policy', 'cross-origin'); super().end_headers()
http.server.ThreadingHTTPServer(('0.0.0.0', 8000), functools.partial(H, directory=sys.argv[1])).serve_forever()
