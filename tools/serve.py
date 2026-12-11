from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'dist'))
ThreadingHTTPServer(("127.0.0.1", 8099), partial(SimpleHTTPRequestHandler, directory=root)).serve_forever()
