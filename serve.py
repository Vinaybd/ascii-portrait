"""Optional: serve the folder at http://localhost:8000 and open it in your browser."""
import http.server
import socketserver
import webbrowser

PORT = 8000
with socketserver.TCPServer(("", PORT), http.server.SimpleHTTPRequestHandler) as httpd:
    print(f"Open http://localhost:{PORT}  (Ctrl+C to stop)")
    webbrowser.open(f"http://localhost:{PORT}")
    httpd.serve_forever()
