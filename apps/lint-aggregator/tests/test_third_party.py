import unittest

from lintagg.files import is_excluded, language_of


class ThirdPartyTest(unittest.TestCase):
    def test_third_party_directories_are_excluded(self):
        for path in ("thirdparty/zlib/z.c", "a/3rdparty/x.cpp", "third_party/x.py", "third-party/x.go", "vendor/x.js"):
            self.assertTrue(is_excluded(path), path)

    def test_java_package_named_thirdparty_is_source(self):
        self.assertFalse(is_excluded("src/main/java/com/shop/thirdparty/Client.java"))

    def test_more_cpp_extensions(self):
        for path in ("a.cxx", "a.hh", "a.hxx", "a.inl"):
            self.assertEqual(language_of(path), "cpp", path)


if __name__ == "__main__":
    unittest.main()
