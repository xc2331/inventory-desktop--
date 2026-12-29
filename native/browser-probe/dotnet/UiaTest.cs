// Minimal probe used to compare the .NET UIA client against the C++ COM client.
// Build: see build.ps1 in this folder.
using System;
using System.Windows.Automation;

internal static class UiaTest
{
    [STAThread]
    private static int Main(string[] args)
    {
        long hwnd = 0;
        if (args.Length > 0) hwnd = long.Parse(args[0]);
        if (hwnd == 0)
        {
            Console.WriteLine("usage: uia-test.exe <hwnd>");
            return 2;
        }
        AutomationElement root = AutomationElement.FromHandle(new IntPtr(hwnd));
        Console.WriteLine("root name='" + root.Current.Name + "' class='" + root.Current.ClassName + "'");
        Console.WriteLine("children=" + root.FindAll(TreeScope.Children, Condition.TrueCondition).Count);
        AutomationElementCollection all = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
        Console.WriteLine("descendants=" + all.Count);

        // manual two-level walk, same as the C++ --walk diagnostic
        TreeWalker raw = TreeWalker.RawViewWalker;
        AutomationElement c1 = raw.GetFirstChild(root);
        int kids = 0;
        while (c1 != null)
        {
            int g = 0;
            AutomationElement c2 = raw.GetFirstChild(c1);
            while (c2 != null)
            {
                if (g < 3) Console.WriteLine("  child-of-child: type=" + c2.Current.ControlType.ProgrammaticName + " class='" + c2.Current.ClassName + "'");
                g++;
                c2 = raw.GetNextSibling(c2);
            }
            Console.WriteLine("  rawchild[" + kids + "] class='" + c1.Current.ClassName + "' grandchildren=" + g);
            kids++;
            c1 = raw.GetNextSibling(c1);
        }

        Condition editCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
        AutomationElementCollection edits = root.FindAll(TreeScope.Descendants, editCond);
        Console.WriteLine("edits=" + edits.Count);
        int shown = 0;
        foreach (AutomationElement e in edits)
        {
            string val = "";
            try
            {
                ValuePattern vp = (ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern);
                val = vp.Current.Value;
            }
            catch (Exception ex) { val = "<" + ex.GetType().Name + ">"; }
            Console.WriteLine("  edit name='" + e.Current.Name + "' id='" + e.Current.AutomationId + "' value='" + val + "'");
            if (++shown >= 5) break;
        }
        return 0;
    }
}
