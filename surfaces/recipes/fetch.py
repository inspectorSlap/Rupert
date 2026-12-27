"""One public web page, for a link a person pasted. Never an address inside the house: every name is resolved here,
every address checked, and the connection goes to the address that was checked. Bounded in time, size and redirects."""
import gzip, http.client, io, ipaddress, re, socket, ssl, time
from urllib.parse import urljoin, urlsplit

from .extract import Unreadable

SECONDS, BYTES, REDIRECTS = 20, 4_000_000, 6
AGENT = 'Mozilla/5.0 (compatible; RupertKitchen/1.0)'
REFUSED = 'That site did not let the kitchen read the page. Open it and use the Send to kitchen button, or paste its text.'


def public(host, port):
    """An address of that name that is on the internet, or Unreadable."""
    try:
        found = [entry[4][0] for entry in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]
    except (OSError, UnicodeError):
        raise Unreadable('That address does not exist, or the house is offline.') from None
    if not found or not all(ipaddress.ip_address(a.split('%')[0]).is_global for a in found):
        raise Unreadable('That is not a page on the internet.')
    return sorted(found, key=lambda a: ':' in a)[0]


def ask(url, left):
    parts = urlsplit(url)
    try:
        port = parts.port or {'http': 80, 'https': 443}[parts.scheme]
    except (KeyError, ValueError):
        raise Unreadable('That is not the address of a page.') from None
    if not parts.hostname or port not in (80, 443) or parts.username:
        raise Unreadable('That is not the address of a page.')
    connection = http.client.HTTPConnection(parts.hostname, port, timeout=max(1, left))
    connection.sock = socket.create_connection((public(parts.hostname, port), port), timeout=max(1, min(8, left)))
    if parts.scheme == 'https':
        connection.sock = ssl.create_default_context().wrap_socket(connection.sock, server_hostname=parts.hostname)
    connection.request('GET', (parts.path or '/') + ('?' + parts.query if parts.query else ''),
                       headers={'User-Agent': AGENT, 'Accept': 'text/html', 'Accept-Language': 'en-US,en;q=0.8', 'Accept-Encoding': 'gzip'})
    return connection, connection.getresponse()


def page(url, ask=ask):
    """(the address it ended at, the page as text)."""
    until = time.monotonic() + SECONDS
    try:
        for _ in range(REDIRECTS):
            if not re.fullmatch(r'https?://[!-~]{1,2000}', url):
                raise Unreadable('That is not the address of a page.')
            connection, answer = ask(url, until - time.monotonic())
            try:
                if answer.status in (301, 302, 303, 307, 308):
                    url = urljoin(url, answer.getheader('Location') or '')
                    continue
                if answer.status != 200:
                    raise Unreadable(REFUSED)
                data = b''
                while len(data) <= BYTES:
                    if time.monotonic() > until:
                        raise Unreadable('That page took too long.')
                    more = answer.read(65536)
                    if not more:
                        break
                    data += more
                if answer.getheader('Content-Encoding') == 'gzip':
                    data = gzip.GzipFile(fileobj=io.BytesIO(data)).read(BYTES + 1)
                if len(data) > BYTES:
                    raise Unreadable('That page is too big to read.')
                named = re.search(r'charset=["\']?([A-Za-z0-9_-]{2,20})', answer.getheader('Content-Type') or '')
                try:
                    return url, data.decode(named[1] if named else 'utf-8', 'replace')
                except LookupError:
                    return url, data.decode('utf-8', 'replace')
            finally:
                connection.close()
    except (OSError, EOFError, http.client.HTTPException):
        raise Unreadable('That page could not be opened just now.') from None
    raise Unreadable(REFUSED)
